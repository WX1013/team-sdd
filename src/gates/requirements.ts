import { markdownSections, visibleMarkdown } from '../markdown/structure.js';
import { ArtifactStore, validateRequiredSections } from '../artifacts/artifact-store.js';
import type { ApprovalArtifact, DeliveryMetadata } from '../domain/types.js';
import type { GateFinding, GateResult } from './types.js';
import { coverageFindingIds, requirementIds } from './coverage.js';

type GateInput = { delivery: DeliveryMetadata; artifacts: ArtifactStore };

const designSections = [
  'System Boundary', 'Overall Architecture', 'Module Design', 'Data Model', 'API',
  'Core Flow', 'Permissions', 'Error Handling', 'Performance', 'Security',
  'Observability', 'Deployment', 'Compatibility / Migration', 'Test Strategy', 'Technical Risks', 'Requirement Coverage',
] as const;

function finding(code: string, message: string, artifact: string, nextStep: string): GateFinding {
  return { code, message, artifact, nextStep };
}

async function hasCurrentApproval(input: GateInput, artifact: ApprovalArtifact): Promise<boolean> {
  const approval = input.delivery.approvals[artifact];
  if (!approval) return false;
  try {
    return await input.artifacts.hasCurrentHash({ deliveryId: input.delivery.id, kind: artifact }, approval.hash);
  } catch {
    return false;
  }
}

function findingsFromSections(errors: string[], artifact: string, prefix: string): GateFinding[] {
  return errors.map((message) => finding(
    `${prefix}_${message.includes('placeholder') ? 'PLACEHOLDER' : 'SECTION_MISSING'}`,
    message,
    artifact,
    `Update ${artifact} to satisfy the required content contract.`,
  ));
}

function hasHeading(markdown: string, aliases: readonly string[]): boolean {
  return markdownSections(markdown, (title) => aliases.includes(title)).length > 0;
}

export async function evaluateRequirementGate(input: GateInput): Promise<GateResult> {
  const findings: GateFinding[] = [];
  let markdown: string | undefined;
  try {
    markdown = visibleMarkdown(await input.artifacts.read({ deliveryId: input.delivery.id, kind: 'requirement' }));
  } catch {
    findings.push(finding('REQUIREMENT_ARTIFACT_MISSING', 'Requirement artifact is missing.', 'requirement.md', 'Create requirement.md with the required sections.'));
  }

  if (markdown !== undefined) {
    const requiredHeadings = [
      { aliases: ['来源', 'Source'], label: 'Source' },
      { aliases: ['范围', 'Scope'], label: 'Scope' },
      { aliases: ['需求基线', 'Baseline'], label: 'Baseline' },
    ] as const;
    for (const { aliases, label } of requiredHeadings) {
      if (hasHeading(markdown, aliases)) continue;
      if (label === 'Baseline') {
        findings.push(finding('REQUIREMENT_BASELINE_MISSING', 'Requirement baseline is missing.', 'requirement.md', 'Add a final Baseline section.'));
      } else {
        findings.push(...findingsFromSections([`Missing required section: ${label}`], 'requirement.md', 'REQUIREMENT'));
      }
    }
    for (const error of validateRequiredSections(markdown, [])) {
      findings.push(...findingsFromSections([error], 'requirement.md', 'REQUIREMENT'));
    }
    const questions = markdownSections(markdown, (title) => /^(Questions|问题)$/i.test(title));
    if (questions.some(({ body }) => /(?:Status|状态)[ \t]*[:：][ \t]*(?:unresolved|open|pending|blocked|未解决|待确认|阻塞|开放)/i.test(body))) {
      findings.push(finding('REQUIREMENT_BLOCKING_QUESTION', 'Requirement has unresolved blocking questions.', 'requirement.md', 'Resolve all blocking questions.'));
    }
  }

  if (!(await hasCurrentApproval(input, 'requirement'))) {
    findings.push(finding('REQUIREMENT_APPROVAL_MISSING', 'Requirement has no current human approval.', 'requirement.md', 'Request a human approval for the current artifact hash.'));
  }
  if (input.delivery.type === 'FEATURE_CHANGE' && !input.delivery.design) {
    findings.push(finding(
      'DESIGN_DECISION_MISSING',
      'Feature change requires a human Design decision before it can advance.',
      'delivery.yaml',
      'Record a human Design decision with required=true or required=false and a reason.',
    ));
  }

  return findings.length === 0 ? { ok: true } : { ok: false, findings };
}

export async function evaluateDesignGate(input: GateInput): Promise<GateResult> {
  if (input.delivery.type === 'FEATURE_CHANGE' && input.delivery.design?.required === false) {
    return { ok: true, skipped: true };
  }

  const findings: GateFinding[] = [];
  if (input.delivery.type === 'FEATURE_CHANGE' && !input.delivery.design) {
    findings.push(finding('DESIGN_DECISION_MISSING', 'Feature change has no design decision.', 'delivery.yaml', 'Record whether design is required and why.'));
  }

  let markdown: string | undefined;
  let requirement = '';
  try {
    requirement = await input.artifacts.read({ deliveryId: input.delivery.id, kind: 'requirement' });
  } catch {
    // The Requirement Gate reports its missing source artifact separately.
  }
  try {
    markdown = visibleMarkdown(await input.artifacts.read({ deliveryId: input.delivery.id, kind: 'design' }));
  } catch {
    findings.push(finding('DESIGN_ARTIFACT_MISSING', 'Design artifact is missing.', 'design.md', 'Create design.md with all required sections.'));
  }

  if (markdown !== undefined) {
    findings.push(...findingsFromSections(validateRequiredSections(markdown, designSections), 'design.md', 'DESIGN'));
    for (const id of coverageFindingIds(requirementIds(requirement), markdownSections(markdown, (title) => title === 'Requirement Coverage').map(({ body }) => body).join('\n'))) {
      findings.push(finding(
        'DESIGN_REQUIREMENT_COVERAGE_MISSING',
        `Design does not cover Requirement identifier ${id}.`,
        'design.md',
        `Add ${id} to the Design Requirement Coverage section.`,
      ));
    }
  }
  if (!(await hasCurrentApproval(input, 'design'))) {
    findings.push(finding('DESIGN_APPROVAL_MISSING', 'Design has no current human approval.', 'design.md', 'Request a human approval for the current artifact hash.'));
  }

  return findings.length === 0 ? { ok: true } : { ok: false, findings };
}
