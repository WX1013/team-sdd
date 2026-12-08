import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ArtifactStore, sha256 } from '../artifacts/artifact-store.js';
import { defaultMinimumConfirmation, detectCheckPreset, readProjectConfig, resolveProjectCheckCommands, type ProjectConfig } from '../config/project-config.js';
import { transitionDelivery, transitionSpec } from '../domain/transitions.js';
import { approvalConfirmations, meetsMinimumConfirmation } from '../domain/types.js';
import type {
  Approval,
  ApprovalArtifact,
  ApprovalConfirmation,
  ConfirmationStrength,
  DeliveryMetadata,
  DeliveryState,
  SpecId,
  SpecState,
  SpecSummary,
  WorkflowEvent,
} from '../domain/types.js';
import { evaluateDesignGate, evaluateRequirementGate } from '../gates/requirements.js';
import { acceptedReviewFindings, evaluateCheckGate, evaluateDeliveryCheckGate, evaluatePlanGate, evaluateSpecGate } from '../gates/specs.js';
import type { GateResult } from '../gates/types.js';
import { resolveActivity } from '../runtime/next-context.js';
import { LocalDeliveryRepository, LocalEventRepository } from '../storage/local-repositories.js';
import { assertProjectPath } from '../storage/project-paths.js';
import { applySpecMutationArtifacts } from '../workflow/spec-mutation-artifacts.js';
import { recoverWorkflowWrite } from '../workflow/workflow-write.js';
import type { AuditFinding, AuditResult, VerifyMode } from './types.js';

const deliveryStates = new Set<DeliveryState>(['REQUIREMENT', 'DESIGN', 'SPEC', 'EXECUTION', 'CHECK', 'DONE']);
const specStates = new Set<SpecState>(['READY', 'PLAN', 'CODE', 'CHECK', 'DONE']);
const approvalArtifacts = ['requirement', 'design', 'spec'] as const;
const approvalEventTypes = approvalArtifacts.map((artifact) => `${artifact}.approved`);
const knownEventTypes = new Set([
  'delivery.created', 'delivery.transitioned', 'delivery.completed',
  'execution.selected', 'design.decided', ...approvalEventTypes,
  'spec.created', 'spec.updated', 'spec.removed', 'spec.reviewed', 'spec.transitioned', 'artifact.submitted', 'check.failed',
]);

function finding(code: string, message: string, artifact: string, nextStep: string): AuditFinding {
  return { code, message, artifact, nextStep };
}

function result(findings: AuditFinding[]): AuditResult {
  return {
    ok: findings.every((entry) => entry.severity === 'info'),
    findings: findings.map((entry) => ({ ...entry, severity: entry.severity ?? 'error' })),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isDeliveryState(value: unknown): value is DeliveryState {
  return typeof value === 'string' && deliveryStates.has(value as DeliveryState);
}

function isSpecState(value: unknown): value is SpecState {
  return typeof value === 'string' && specStates.has(value as SpecState);
}

function eventArtifact(delivery: DeliveryMetadata): string {
  return join('.sdd', 'events', `${delivery.id}.jsonl`);
}

function validSpecId(value: unknown): value is SpecId {
  return typeof value === 'string' && /^SP-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);
}

function eventFieldError(event: WorkflowEvent): string | undefined {
  const metadata = event.metadata;
  const isApproval = approvalEventTypes.some((type) => type === event.type);
  if ((isApproval || event.type === 'design.decided') && metadata?.confirmation !== undefined
    && !approvalConfirmations.includes(metadata.confirmation as ApprovalConfirmation)) {
    return `${event.type} has an unsupported confirmation method.`;
  }
  if (event.type === 'execution.selected' && (metadata?.actorType !== 'human' || typeof metadata.selectedBy !== 'string' || !metadata.selectedBy.trim() || !['native', 'superpowers'].includes(String(metadata.method)) || !['inline', 'auto', 'subagent'].includes(String(metadata.delegation)))) return 'execution.selected requires a human selector and valid method/delegation.';
  const hasHash = typeof metadata?.hash === 'string' && /^sha256:[a-f0-9]{64}$/.test(metadata.hash);
  if (event.type === 'design.decided' && (metadata?.actorType !== 'human' || typeof metadata.approvedBy !== 'string' || !metadata.approvedBy.trim() || typeof metadata.required !== 'boolean' || typeof metadata.reason !== 'string' || !metadata.reason.trim())) {
    return 'design.decided requires human actor, approver, required, and reason metadata.';
  }
  if (['spec.created', 'spec.updated', 'spec.removed'].includes(event.type) && !validSpecId(metadata?.specId)) {
    return `${event.type} requires a valid Spec Pack ID.`;
  }
  if (event.type === 'spec.updated' || (event.type === 'spec.created' && metadata?.spec !== undefined)) {
    const spec = metadata?.spec as SpecSummary | undefined;
    if (spec?.id !== metadata?.specId || !spec || spec.state !== 'READY' || typeof spec.title !== 'string' || !spec.title.trim()
      || !Array.isArray(spec.dependencies) || !spec.dependencies.every(validSpecId)
      || !Array.isArray(spec.acceptanceCriteria) || !spec.acceptanceCriteria.every((id) => typeof id === 'string' && /^AC-\d+$/.test(id))) {
      return `${event.type} requires the recorded READY Spec metadata.`;
    }
  }
  if (event.type === 'spec.removed' && (typeof metadata?.archivedId !== 'string'
    || !metadata.archivedId.startsWith(String(metadata.specId) + '-') || !/^SP-[A-Za-z0-9_-]+$/.test(metadata.archivedId))) {
    return 'spec.removed requires a valid archive directory name.';
  }
  if (event.type === 'artifact.submitted' && (typeof metadata?.kind !== 'string' || !['requirement', 'design', 'spec', 'plan', 'check'].includes(metadata.kind) || !hasHash || (metadata.kind === 'plan' && !validSpecId(metadata.specId)) || (metadata.specId !== undefined && !validSpecId(metadata.specId)))) {
    return 'artifact.submitted requires a valid artifact kind, SHA-256 hash, and a valid Spec Pack ID when required or supplied.';
  }
  if (isApproval && (typeof metadata?.approvedBy !== 'string' || !metadata.approvedBy.trim() || !hasHash)) {
    return `${event.type} requires an approver and SHA-256 hash.`;
  }
  if (event.type === 'spec.reviewed' && (!hasHash || typeof metadata?.specId !== 'string' || !/^SP-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(metadata.specId))) return 'spec.reviewed requires a Spec ID and accepted report hash.';
  if (event.type === 'check.failed' && (typeof metadata?.specId !== 'string' || !/^SP-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(metadata.specId))) {
    return 'check.failed requires a valid Spec Pack ID.';
  }
  return undefined;
}

function auditEvents(delivery: DeliveryMetadata, events: WorkflowEvent[]): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const artifact = eventArtifact(delivery);
  let deliveryState: DeliveryState | undefined;
  let deliveryCreated = false;
  let designDecision: DeliveryMetadata['design'];
  const latestApprovals = new Map<ApprovalArtifact, WorkflowEvent['metadata']>();
  let deliveryCheckSubmitted = false;
  let completionCount = 0;
  let executionSelections = 0;
  const acceptedReviews = new Map<string, string>();
  const specHistory = new Map<SpecId, SpecState>();
  const specRecords = new Map<SpecId, SpecSummary>();

  const deliveryHistoryFinding = (message: string) => findings.push(finding(
    'EVENT_DELIVERY_HISTORY_INVALID',
    message,
    artifact,
    'Restore one contiguous Delivery event history anchored by delivery.created.',
  ));
  const specHistoryFinding = (message: string) => findings.push(finding(
    'EVENT_SPEC_HISTORY_INVALID',
    message,
    artifact,
    'Restore one contiguous Spec Pack event history anchored by spec.created.',
  ));

  for (const [index, event] of events.entries()) {
    if (event.deliveryId !== delivery.id) {
      findings.push(finding(
        'EVENT_DELIVERY_ID_INVALID',
        `Event Delivery ID ${event.deliveryId} does not match ${delivery.id}.`,
        artifact,
        `Change the event Delivery ID to ${delivery.id} or move the event to the matching log.`,
      ));
    }

    if (!knownEventTypes.has(event.type)) {
      findings.push(finding(
        'EVENT_TYPE_UNKNOWN',
        `Event type ${event.type} is not supported by this workflow version.`,
        artifact,
        'Remove the unknown event or upgrade the workflow implementation that defines it.',
      ));
      continue;
    }

    const fieldError = eventFieldError(event);
    if (fieldError) {
      findings.push(finding('EVENT_FIELDS_INVALID', fieldError, artifact, 'Restore the required fields for this event type.'));
      continue;
    }

    if (event.type === 'delivery.created') {
      if (deliveryCreated) {
        deliveryHistoryFinding('Delivery history contains more than one delivery.created anchor.');
      } else {
        if (index !== 0) deliveryHistoryFinding('delivery.created must be the first event in a Delivery history.');
        deliveryCreated = true;
        deliveryState = 'REQUIREMENT';
      }
      continue;
    }

    if (event.type === 'delivery.transitioned') {
      if (!isDeliveryState(event.previousState) || !isDeliveryState(event.nextState)) {
        findings.push(finding(
          'EVENT_DELIVERY_TRANSITION_INVALID',
          'Delivery transition event has missing or invalid states.',
          artifact,
          'Record valid previousState and nextState Delivery states.',
        ));
        continue;
      }
      if (!deliveryCreated || !deliveryState) {
        deliveryHistoryFinding('Delivery transition appears before the delivery.created REQUIREMENT anchor.');
        continue;
      }
      if (event.previousState !== deliveryState) {
        deliveryHistoryFinding(`Delivery transition starts at ${event.previousState}, but the derived prior state is ${deliveryState}; expected ${deliveryState}.`);
        continue;
      }
      try {
        transitionDelivery(event.previousState, event.nextState);
        if (event.previousState === 'REQUIREMENT') {
          const required = delivery.type === 'APPLICATION_INIT' ? true : designDecision?.required;
          const expected = required === undefined ? undefined : required ? 'DESIGN' : 'SPEC';
          if (event.nextState !== expected) deliveryHistoryFinding('Requirement transition does not match the required Design path and recorded human decision.');
        }
        const prerequisite = event.previousState === 'REQUIREMENT' ? 'requirement'
          : event.previousState === 'DESIGN' ? 'design' : event.previousState === 'SPEC' ? 'spec' : undefined;
        if (prerequisite && !latestApprovals.has(prerequisite)) {
          deliveryHistoryFinding(`Delivery moved past ${event.previousState} before its human approval was recorded.`);
        }
        if (event.nextState === 'CHECK' && (!specHistory.size || [...specHistory.values()].some((state) => state !== 'DONE'))) {
          deliveryHistoryFinding('Delivery moved to CHECK before all registered Spec Packs completed.');
        }
        if (event.nextState === 'DONE' && !deliveryCheckSubmitted) {
          deliveryHistoryFinding('Delivery moved to DONE before a Delivery Check submission was recorded.');
        }
        deliveryState = event.nextState;
      } catch (error) {
        findings.push(finding(
          'EVENT_DELIVERY_TRANSITION_INVALID',
          errorMessage(error),
          artifact,
          'Replace the event with a legal Delivery transition.',
        ));
      }
      continue;
    }

    if (event.type === 'spec.reviewed') {
      acceptedReviews.set(String(event.metadata?.specId), String(event.metadata?.hash));
      continue;
    }

    if (event.type === 'execution.selected') {
      executionSelections++;
      const selected = delivery.execution;
      if (!selected || event.metadata?.method !== selected.method || event.metadata?.delegation !== selected.delegation || event.metadata?.selectedBy !== selected.selectedBy || event.metadata?.selectedAt !== selected.selectedAt) {
        findings.push(finding('EXECUTION_SELECTION_EVENT_INVALID', 'Recorded execution choice differs from its human selection event.', artifact, 'Reconcile using the Core execution-selection history.'));
      }
      continue;
    }

    const approvedArtifact = approvalArtifacts.find((name) => event.type === `${name}.approved`);
    if (approvedArtifact) {
      if (!deliveryCreated || deliveryState === 'DONE') deliveryHistoryFinding('Approval event is outside an open Delivery.');
      latestApprovals.set(approvedArtifact, event.metadata);
      continue;
    }

    if (event.type === 'design.decided') {
      if (delivery.type !== 'FEATURE_CHANGE' || deliveryState !== 'REQUIREMENT') {
        deliveryHistoryFinding('A Design decision is only valid during Requirement for a Feature Change.');
      } else {
        designDecision = {
          required: event.metadata!.required as boolean,
          reason: event.metadata!.reason as string,
          approvedBy: event.metadata!.approvedBy as string,
          confirmation: event.metadata!.confirmation as ApprovalConfirmation | undefined,
        };
      }
      continue;
    }

    if (event.type === 'artifact.submitted' && event.metadata?.kind === 'check' && event.metadata.specId === undefined) {
      if (deliveryState !== 'CHECK') deliveryHistoryFinding('Delivery Check was submitted outside the CHECK state.');
      else deliveryCheckSubmitted = true;
    }
    if (event.type === 'delivery.completed') {
      completionCount++;
      if (deliveryState !== 'DONE' || completionCount !== 1) deliveryHistoryFinding('Delivery completion must follow its single transition to DONE.');
    }

    if (event.type === 'spec.created') {
      const specId = event.metadata?.specId;
      if (!validSpecId(specId)) {
        specHistoryFinding('spec.created must declare a valid Spec Pack ID.');
        continue;
      }
      if (specHistory.has(specId as SpecId)) {
        specHistoryFinding(`Spec Pack ${specId} has more than one spec.created READY anchor.`);
        continue;
      }
      specHistory.set(specId, 'READY');
      if (event.metadata?.spec) specRecords.set(specId, event.metadata.spec as SpecSummary);
      continue;
    }

    if (event.type === 'spec.updated' || event.type === 'spec.removed') {
      const specId = event.metadata?.specId as SpecId;
      if (deliveryState !== 'SPEC' || specHistory.get(specId) !== 'READY') {
        specHistoryFinding(`${event.type} requires an existing READY Spec Pack during SPEC.`);
      } else if (event.type === 'spec.removed') {
        specHistory.delete(specId);
        specRecords.delete(specId);
      } else {
        specRecords.set(specId, event.metadata!.spec as SpecSummary);
      }
      continue;
    }

    if (event.type === 'spec.transitioned') {
      const specId = event.metadata?.specId;
      const previousState = event.metadata?.previousState;
      const nextState = event.metadata?.nextState;
      if (typeof specId !== 'string' || !isSpecState(previousState) || !isSpecState(nextState)) {
        findings.push(finding(
          'EVENT_SPEC_TRANSITION_INVALID',
          'Spec transition event metadata must include a Spec Pack ID and valid previous and next states.',
          artifact,
          'Record specId, previousState, and nextState in the event metadata.',
        ));
        continue;
      }
      const spec = delivery.specs.find((candidate) => candidate.id === specId);
      if (!spec) {
        findings.push(finding(
          'EVENT_SPEC_TRANSITION_INVALID',
          `Spec transition references unknown Spec Pack ${specId}.`,
          artifact,
          'Reference a Spec Pack declared in delivery.yaml.',
        ));
        continue;
      }
      const derivedState = specHistory.get(spec.id);
      if (!derivedState) {
        specHistoryFinding(`Spec transition for ${spec.id} appears before its spec.created READY anchor.`);
        continue;
      }
      if (previousState !== derivedState) {
        specHistoryFinding(`Spec transition for ${spec.id} starts at ${previousState}, but the derived prior state is ${derivedState}; expected ${derivedState}.`);
        continue;
      }
      try {
        transitionSpec(previousState, nextState);
        specHistory.set(spec.id, nextState);
      } catch (error) {
        findings.push(finding(
          'EVENT_SPEC_TRANSITION_INVALID',
          errorMessage(error),
          artifact,
          'Replace the event with a legal Spec Pack transition.',
        ));
      }
    }
  }

  if ((delivery.execution && executionSelections !== 1) || executionSelections > 1) findings.push(finding('EXECUTION_SELECTION_EVENT_INVALID', 'A selected execution choice requires exactly one matching human event.', artifact, 'Use the Core selection command; do not edit execution metadata.'));

  if (!deliveryCreated) {
    deliveryHistoryFinding('Delivery history is missing its delivery.created REQUIREMENT anchor.');
  } else if (deliveryState !== delivery.state) {
    findings.push(finding(
      'EVENT_DELIVERY_TRANSITION_INVALID',
      `Latest Delivery transition ends in ${deliveryState}, but metadata is ${delivery.state}.`,
      artifact,
      'Reconcile delivery.yaml with the latest legal Delivery transition.',
    ));
  }

  if (delivery.type === 'FEATURE_CHANGE' && (
    delivery.design?.required !== designDecision?.required || delivery.design?.reason !== designDecision?.reason
    || delivery.design?.confirmation !== designDecision?.confirmation
    || ((delivery.design?.confirmation || delivery.design?.approvedBy !== undefined) && delivery.design?.approvedBy !== designDecision?.approvedBy)
  )) {
    findings.push(finding('DESIGN_DECISION_EVENT_MISMATCH', 'Feature Change metadata differs from its recorded human Design decision.', artifact, 'Restore the recorded human Design decision without rewriting workflow history.'));
  }
  for (const name of approvalArtifacts) {
    const approval = delivery.approvals[name];
    const logged = latestApprovals.get(name);
    if (approval?.hash !== logged?.hash || approval?.approvedBy !== logged?.approvedBy
      || approval?.confirmation !== logged?.confirmation) {
      findings.push(finding('APPROVAL_EVENT_MISMATCH', `${name} approval differs from its latest matching event.`, artifact, 'Reconcile the approval with its human approval event.'));
    }
  }
  if (delivery.state === 'DONE' && completionCount !== 1) deliveryHistoryFinding('A DONE Delivery requires exactly one completion event.');

  for (const specId of specHistory.keys()) {
    if (!delivery.specs.some((spec) => spec.id === specId)) specHistoryFinding(`Spec Pack ${specId} exists in events but is absent from delivery metadata.`);
  }
  for (const spec of delivery.specs) {
    if (spec.reviewCheckHash !== acceptedReviews.get(spec.id)) findings.push(finding('SPEC_REVIEW_RECORD_STALE', `${spec.id} accepted review marker differs from its event history.`, artifact, 'Restore the accepted review metadata and history.'));
    const recorded = specRecords.get(spec.id);
    if (recorded && (recorded.title !== spec.title || recorded.dependencies.join(',') !== spec.dependencies.join(',')
      || recorded.acceptanceCriteria.join(',') !== spec.acceptanceCriteria.join(','))) {
      specHistoryFinding(`Spec Pack ${spec.id} metadata differs from its latest create or update event.`);
    }
    const latestState = specHistory.get(spec.id);
    if (!latestState) {
      specHistoryFinding(`Spec Pack ${spec.id} is declared in metadata but is missing its spec.created READY anchor.`);
    } else if (latestState !== spec.state) {
      findings.push(finding(
        'EVENT_SPEC_TRANSITION_INVALID',
        `Latest transition for ${spec.id} ends in ${latestState}, but metadata is ${spec.state}.`,
        artifact,
        `Reconcile ${spec.id} metadata with its latest legal transition.`,
      ));
    }
  }

  return findings;
}

function auditMetadata(delivery: DeliveryMetadata): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const artifact = join('sdd', 'deliveries', delivery.id, 'delivery.yaml');
  const ids = new Set<string>();
  for (const spec of delivery.specs) {
    if (ids.has(spec.id)) {
      findings.push(finding('DELIVERY_SPEC_ID_DUPLICATE', `Delivery metadata declares Spec Pack ${spec.id} more than once.`, artifact, 'Remove the duplicate Spec Pack entry.'));
    }
    ids.add(spec.id);
  }
  for (const spec of delivery.specs) {
    for (const dependency of spec.dependencies) {
      if (dependency === spec.id) {
        findings.push(finding('DELIVERY_SPEC_SELF_DEPENDENCY', `Spec Pack ${spec.id} depends on itself.`, artifact, 'Remove the self dependency.'));
      } else if (!ids.has(dependency)) {
        findings.push(finding('DELIVERY_SPEC_DEPENDENCY_UNKNOWN', `Spec Pack ${spec.id} depends on unknown Spec Pack ${dependency}.`, artifact, 'Reference an existing Spec Pack or remove the dependency.'));
      }
    }
  }
  for (const artifactName of ['requirement', 'design', 'spec'] as const) {
    const approval = delivery.approvals[artifactName];
    if (approval && approval.artifact !== artifactName) {
      findings.push(finding('DELIVERY_APPROVAL_ARTIFACT_MISMATCH', `Approval key ${artifactName} contains artifact ${approval.artifact}.`, artifact, `Move the approval to the ${approval.artifact} field or correct its artifact value.`));
    }
  }
  const afterSpec = ['EXECUTION', 'CHECK', 'DONE'].includes(delivery.state);
  if (afterSpec && delivery.specs.length === 0) {
    findings.push(finding('SPEC_PACK_MISSING', 'An executing or completed Delivery must have at least one Spec Pack.', artifact, 'Restore the registered Spec Packs.'));
  }
  const requiredApprovals: ApprovalArtifact[] = [];
  if (delivery.state !== 'REQUIREMENT') {
    requiredApprovals.push('requirement');
    if (delivery.type === 'FEATURE_CHANGE' && !delivery.design) {
      findings.push(finding('DESIGN_DECISION_EVENT_MISSING', 'The Feature Change advanced without a Design decision.', artifact, 'Restore the human Design decision and its event.'));
    }
  }
  if (['SPEC', 'EXECUTION', 'CHECK', 'DONE'].includes(delivery.state)
    && (delivery.type === 'APPLICATION_INIT' || delivery.design?.required === true)) requiredApprovals.push('design');
  if (afterSpec) requiredApprovals.push('spec');
  for (const name of requiredApprovals) {
    if (!delivery.approvals[name]) findings.push(finding('DELIVERY_APPROVAL_MISSING', `Delivery has no required ${name} approval.`, artifact, 'Restore the actual human approval and matching event.'));
  }
  if (delivery.state === 'DONE' && delivery.specs.some((spec) => spec.state !== 'DONE')) {
    findings.push(finding('DELIVERY_DONE_WITH_INCOMPLETE_SPECS', 'Delivery is DONE while one or more Spec Packs are not DONE.', artifact, 'Complete all Spec Packs or restore the Delivery state.'));
  }
  if (delivery.type === 'APPLICATION_INIT' && delivery.design?.required === false) {
    findings.push(finding('DELIVERY_DESIGN_INVALID', 'APPLICATION_INIT cannot declare that Technical Design is not required.', artifact, 'Remove the Design decision or mark Design as required.'));
  }
  return findings;
}

async function auditSpecDirectories(root: string, delivery: DeliveryMetadata, pendingRemoval?: SpecId): Promise<AuditFinding[]> {
  const findings: AuditFinding[] = [];
  const directory = join(root, 'sdd', 'deliveries', delivery.id, 'specs');
  let entries: Array<{ isDirectory(): boolean; isSymbolicLink(): boolean; name: string }>;
  try {
    await assertProjectPath(root, directory, 'directory');
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return findings;
    findings.push(finding('SPEC_DIRECTORY_INVALID', errorMessage(error), join('sdd', 'deliveries', delivery.id, 'specs'), 'Restore the Spec Pack directory structure.'));
    return findings;
  }
  const declared = new Set<string>(delivery.specs.map((spec) => spec.id));
  for (const entry of entries.filter((candidate) => candidate.isDirectory() || candidate.isSymbolicLink())) {
    if (entry.isSymbolicLink()) {
      findings.push(finding('SPEC_DIRECTORY_INVALID', `Spec directory ${entry.name} is a symbolic link.`, join('sdd', 'deliveries', delivery.id, 'specs', entry.name), 'Restore a real Spec Pack directory.'));
    } else if (entry.name === '.removed') {
      continue;
    } else if (!/^SP-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(entry.name)) {
      findings.push(finding('SPEC_DIRECTORY_INVALID', `Spec directory ${entry.name} has an invalid Spec Pack ID.`, join('sdd', 'deliveries', delivery.id, 'specs', entry.name), 'Rename or remove the invalid Spec Pack directory.'));
    } else if (!declared.has(entry.name) && entry.name !== pendingRemoval) {
      findings.push(finding('SPEC_DIRECTORY_UNREGISTERED', `Spec directory ${entry.name} is not declared in delivery.yaml.`, join('sdd', 'deliveries', delivery.id, 'specs', entry.name), 'Register the Spec Pack in delivery.yaml or remove the directory.'));
    }
  }
  return findings;
}

const checkTimeoutMs = 10 * 60 * 1000;

function runCiCheck(root: string, commandParts: readonly [string, ...string[]]): Promise<void> {
  const [command, ...args] = commandParts;
  // The Windows shell receives only the fixed, validated preset tuple.
  const windows = process.platform === 'win32';
  const child = spawn(windows ? 'cmd.exe' : command, windows ? ['/d', '/s', '/c', commandParts.join(' ')] : args, {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    let tail = '';
    const record = (chunk: string) => { tail = (tail + chunk).slice(-2000); };
    child.stdout?.setEncoding('utf8').on('data', record);
    child.stderr?.setEncoding('utf8').on('data', record);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      // Descendants can still hold inherited pipes. Do not wait for them to close.
      child.stdout?.destroy();
      child.stderr?.destroy();
      reject(new Error(`Exceeded the ${checkTimeoutMs / 60000}-minute check timeout.\n${tail.trim()}`));
    }, checkTimeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Exited with ${code ?? signal}.\n${tail.trim()}`));
    });
  });
}

async function runCiChecks(root: string, config: ProjectConfig): Promise<AuditFinding[]> {
  const findings: AuditFinding[] = [];
  const preset = detectCheckPreset(config.checks) ?? 'node';
  const manifestByPreset: Record<string, string> = {
    node: 'package.json',
    maven: 'pom.xml',
    gradle: 'build.gradle',
    go: 'go.mod',
    python: 'pyproject.toml',
    dotnet: '*.csproj',
  };
  const manifestArtifact = manifestByPreset[preset] ?? 'package.json';
  const checks = resolveProjectCheckCommands(config.checks);
  for (const commandParts of [checks.test, checks.typecheck, checks.build]) {
    const [command, ...args] = commandParts;
    try {
      await runCiCheck(root, commandParts);
    } catch (error) {
      const rendered = [command, ...args].join(' ');
      findings.push(finding(
        'CI_CHECK_FAILED',
        `CI check failed: ${rendered}\n${errorMessage(error)}`,
        manifestArtifact,
        `Fix ${rendered} and rerun Team SDD CI verification.`,
      ));
      break;
    }
  }
  return findings;
}

async function auditApproval(
  delivery: DeliveryMetadata,
  artifact: ApprovalArtifact,
  artifacts: ArtifactStore,
): Promise<AuditFinding | undefined> {
  const approval = delivery.approvals[artifact];
  if (!approval) return undefined;
  try {
    const current = artifact === 'spec'
      ? await artifacts.hasCurrentSpecSetHash(delivery, approval.hash)
      : await artifacts.hasCurrentHash({ deliveryId: delivery.id, kind: artifact }, approval.hash);
    if (current) return undefined;
    return finding(
      `${artifact.toUpperCase()}_APPROVAL_STALE`,
      `${artifact} approval does not match the current artifact hash.`,
      artifact === 'spec' ? 'specs/' : `${artifact}.md`,
      `Request a new human approval for the current ${artifact} artifact.`,
    );
  } catch (error) {
    return finding(
      `${artifact.toUpperCase()}_APPROVAL_STALE`,
      `Unable to validate the current ${artifact} approval: ${errorMessage(error)}`,
      artifact === 'spec' ? 'specs/' : `${artifact}.md`,
      `Restore the approved ${artifact} artifact or request a new human approval.`,
    );
  }
}

async function evaluateActiveGate(
  delivery: DeliveryMetadata,
  artifacts: ArtifactStore,
): Promise<GateResult> {
  const activity = resolveActivity(delivery);
  if (activity === 'REQUIREMENT') return evaluateRequirementGate({ delivery, artifacts });
  if (activity === 'DESIGN') return evaluateDesignGate({ delivery, artifacts });
  if (activity === 'SPEC_SPLIT') return evaluateSpecGate({ delivery, artifacts });
  const activeSpec = delivery.specs.find((spec) => spec.state !== 'DONE');
  if (activity === 'PLAN' && activeSpec) return evaluatePlanGate({ delivery, specId: activeSpec.id, artifacts });
  if (activity === 'CHECK' && activeSpec) return evaluateCheckGate({ delivery, specId: activeSpec.id, artifacts });
  if (activity === 'CHECK') return evaluateDeliveryCheckGate({ delivery, artifacts });
  if (activity === 'DONE') return { ok: true };
  return {
    ok: false,
    findings: [finding(
      'EXECUTION_ACTION_REQUIRED',
      'The active Spec Pack is in CODE and must be implemented through the selected execution runtime.',
      `${activeSpec?.id ?? 'specs'}/`,
      'Run the implementation logical skill and submit resulting artifacts.',
    )],
  };
}

function auditApprovalStrength(delivery: DeliveryMetadata, minimum: ConfirmationStrength): AuditFinding[] {
  const recorded: [string, Pick<Approval, 'confirmation'> | undefined][] = [
    ...approvalArtifacts.map((artifact): [string, Approval | undefined] => [artifact, delivery.approvals[artifact]]),
  ];
  // A Design decision is immutable after Requirement. Later policy changes cannot be applied to it.
  if (delivery.state === 'REQUIREMENT') recorded.push(['Design decision', delivery.design]);
  return recorded.flatMap(([label, approval]) => {
    if (!approval?.confirmation || meetsMinimumConfirmation(approval.confirmation, minimum)) return [];
    return [finding(
      'APPROVAL_CONFIRMATION_TOO_WEAK',
      `${label} uses ${approval.confirmation}, below the ${minimum} project minimum.`,
      join('sdd', 'deliveries', delivery.id, 'delivery.yaml'),
      'Use a confirmation form or an interactive terminal for approvals that can be recorded again.',
    )];
  });
}

export async function findInterruptedWorkflowWrite(
  root: string, delivery: DeliveryMetadata, history: WorkflowEvent[],
): Promise<ReturnType<typeof recoverWorkflowWrite>> {
  const recovery = recoverWorkflowWrite(delivery, history);
  if (!recovery) return undefined;
  const { updated, batch } = recovery;
  const prior = history.slice(0, -batch.length);
  if (auditEvents(delivery, prior).length || auditEvents(updated, history).length || auditMetadata(updated).length) return undefined;
  const pendingArtifacts = await applySpecMutationArtifacts(root, delivery.id, batch, false).catch(() => undefined);
  if (!pendingArtifacts || (await auditSpecDirectories(root, updated, pendingArtifacts.pendingRemoval)).length) return undefined;
  const artifacts = new ArtifactStore(root);
  for (const [artifact, approval] of Object.entries(updated.approvals) as [ApprovalArtifact, Approval][]) {
    if (approval.hash !== delivery.approvals[artifact]?.hash && await auditApproval(updated, artifact, artifacts)) return undefined;
  }
  for (const event of batch) {
    if (event.type !== 'artifact.submitted') continue;
    const { kind, hash, specId } = event.metadata ?? {};
    if (kind !== 'requirement' && kind !== 'design' && kind !== 'spec' && kind !== 'plan' && kind !== 'check') return undefined;
    if (specId !== undefined && !validSpecId(specId)) return undefined;
    const current = kind === 'spec'
      ? await artifacts.hashSpecSet(updated).catch(() => undefined)
      : await artifacts.hash({ deliveryId: delivery.id, kind, specId }).catch(() => undefined);
    if (current === undefined || current !== hash) return undefined;
  }
  return recovery;
}

export async function auditDelivery(input: {
  root: string;
  delivery: DeliveryMetadata;
  mode: VerifyMode;
  minimumConfirmation?: ConfirmationStrength;
  strictActive?: boolean;
}): Promise<AuditResult> {
  const findings: AuditFinding[] = [];
  const events = new LocalEventRepository(input.root);
  const artifacts = new ArtifactStore(input.root);
  findings.push(...auditMetadata(input.delivery));
  findings.push(...await auditSpecDirectories(input.root, input.delivery));

  try {
    const history = await events.read(input.delivery.id);
    const interrupted = await findInterruptedWorkflowWrite(input.root, input.delivery, history);
    if (interrupted) {
      return result([finding('WORKFLOW_WRITE_INTERRUPTED', 'The event log contains one complete operation ahead of delivery.yaml.',
        eventArtifact(input.delivery), `Run sdd repair ${input.delivery.id} --apply to reconcile the recorded operation.`)]);
    }
    findings.push(...auditEvents(input.delivery, history));
    if (input.delivery.state === 'DONE') {
      const submitted = history.filter((event) => event.type === 'artifact.submitted' && event.metadata?.kind === 'check' && event.metadata.specId === undefined).at(-1);
      const report = await artifacts.read({ deliveryId: input.delivery.id, kind: 'check' }).catch(() => undefined);
      if (!report?.trim() || sha256(report) !== submitted?.metadata?.hash || !submitted) {
        findings.push(finding('DELIVERY_CHECK_RECORD_STALE', 'The completed Delivery Check is missing or differs from its submission.', 'check.md', 'Restore the exact submitted Delivery Check.'));
      }
    }
  } catch (error) {
    findings.push(finding(
      'EVENT_LOG_INVALID',
      errorMessage(error),
      eventArtifact(input.delivery),
      'Repair or remove malformed event rows without changing valid workflow history.',
    ));
  }

  for (const artifact of ['requirement', 'design', 'spec'] as const) {
    const approvalFinding = await auditApproval(input.delivery, artifact, artifacts);
    if (approvalFinding) findings.push(approvalFinding);
  }

  findings.push(...await acceptedReviewFindings({ delivery: input.delivery, artifacts }));

  if (input.delivery.state === 'DONE') {
    for (const gate of [await evaluateRequirementGate({ delivery: input.delivery, artifacts }), await evaluateDesignGate({ delivery: input.delivery, artifacts }), await evaluateSpecGate({ delivery: input.delivery, artifacts })]) {
      if (!gate.ok) findings.push(...gate.findings);
    }
    for (const spec of input.delivery.specs) {
      for (const kind of ['plan', 'check'] as const) {
        const content = await artifacts.read({ deliveryId: input.delivery.id, specId: spec.id, kind }).catch(() => undefined);
        if (!content?.trim()) findings.push(finding('COMPLETED_SPEC_ARTIFACT_MISSING', `Completed ${spec.id} has no readable ${kind}.md.`, `specs/${spec.id}/${kind}.md`, 'Restore the original completed artifact.'));
      }
    }
  }

  if (input.mode === 'ci') {
    if (input.delivery.state !== 'DONE') {
      const minimum = input.minimumConfirmation
        ?? (await readProjectConfig(input.root).catch(() => undefined))?.approval?.minimumConfirmation
        ?? defaultMinimumConfirmation;
      findings.push(...auditApprovalStrength(input.delivery, minimum));
    }
    try {
      const gate = await evaluateActiveGate(input.delivery, artifacts);
      if (!gate.ok) {
        for (const entry of gate.findings) {
          if (findings.some((existing) => existing.code === entry.code && existing.artifact === entry.artifact)) continue;
          const blocked = input.strictActive || entry.code.endsWith('_APPROVAL_STALE');
          findings.push({ ...entry, severity: blocked ? 'error' : 'info' });
        }
      } else if (input.strictActive && input.delivery.state !== 'DONE') {
        findings.push(finding('ACTIVE_DELIVERY_INCOMPLETE', 'The Delivery is still in progress.',
          join('sdd', 'deliveries', input.delivery.id), 'Complete the Delivery before running strict CI verification.'));
      }
    } catch (error) {
      findings.push(finding(
        'DELIVERY_GATE_INVALID',
        `Unable to evaluate the active Delivery Gate: ${errorMessage(error)}`,
        join('sdd', 'deliveries', input.delivery.id),
        'Restore the active Gate artifacts and rerun CI verification.',
      ));
    }
  }

  return result(findings);
}

export async function auditRepository(input: {
  root: string;
  mode: 'hook' | 'ci';
  strictActive?: boolean;
}): Promise<AuditResult> {
  const findings: AuditFinding[] = [];
  const deliveries = new LocalDeliveryRepository(input.root);
  let config: ProjectConfig | undefined;

  try {
    config = await readProjectConfig(input.root);
  } catch (error) {
    findings.push(finding(
      'PROJECT_CONFIG_INVALID',
      errorMessage(error),
      join('.sdd', 'config.yaml'),
      'Initialize or correct the Team SDD project configuration.',
    ));
  }

  let deliveryIds: Awaited<ReturnType<LocalDeliveryRepository['listIds']>> = [];
  try {
    deliveryIds = await deliveries.listIds();
  } catch (error) {
    findings.push(finding(
      'DELIVERY_REPOSITORY_INVALID',
      errorMessage(error),
      join('sdd', 'deliveries'),
      'Ensure every Delivery directory has a valid Delivery ID.',
    ));
  }

  for (const deliveryId of deliveryIds) {
    let delivery: DeliveryMetadata;
    try {
      delivery = await deliveries.read(deliveryId);
    } catch (error) {
      findings.push(finding(
        'DELIVERY_METADATA_INVALID',
        errorMessage(error),
        join('sdd', 'deliveries', deliveryId, 'delivery.yaml'),
        'Correct the Delivery metadata to match the Team SDD schema.',
      ));
      continue;
    }
    const deliveryAudit = await auditDelivery({
      root: input.root, delivery, mode: input.mode, strictActive: input.strictActive, minimumConfirmation: config?.approval?.minimumConfirmation ?? defaultMinimumConfirmation,
    });
    findings.push(...deliveryAudit.findings);
  }

  if (input.mode === 'ci' && config) {
    findings.push(...await runCiChecks(input.root, config));
  }

  return result(findings);
}
