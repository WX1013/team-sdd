import { buildAgentContext } from '../runtime/agent-context.js';
import { access, lstat, mkdir, readdir, readFile, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ArtifactStore, deliveryDirectory, sha256, type ArtifactKind } from '../artifacts/artifact-store.js';
import { auditDelivery, auditRepository } from '../audit/repository-audit.js';
import type { AuditFinding, AuditResult } from '../audit/types.js';
import { checkPresetNames, checkPresets, defaultProjectConfig, detectCheckPreset, gradleWrapperFile, initializeProjectConfig, readProjectConfig, writeProjectConfig, type CheckPreset, type ProjectConfig, type ProjectExecutionStrategy } from '../config/project-config.js';
import { DomainError } from '../domain/errors.js';
import { transitionDelivery } from '../domain/transitions.js';
import { designImpacts, parseDeliveryId, parseSpecId, type ApprovalArtifact, type DeliveryId, type DeliveryMetadata, type DeliveryType, type DesignDecision, type DesignImpact, type ExecutionMethod, type ExecutionDelegation, type SpecId, type SpecSummary, type WorkflowEvent } from '../domain/types.js';
import { evaluateDesignGate, evaluateRequirementGate } from '../gates/requirements.js';
import { evaluateCheckGate, evaluateDeliveryCheckGate, evaluatePlanGate, evaluateSpecGate } from '../gates/specs.js';
import type { GateFinding, GateResult } from '../gates/types.js';
import { inspectGitHook, installGitHook } from '../integrations/git-hook.js';
import { agentNames, createProjectAgentInstaller, hasTeamSddClaudeGuardHook, type AgentName, type AgentSelection } from '../agents/index.js';
import { resolveActivity, type Activity } from '../runtime/next-context.js';
import { executionMethods, executionDelegations } from '../domain/types.js';
import { reviewCapabilityFor, type AgentCapabilities } from '../runtime/capabilities.js';
import type { ResolvedSkillRuntime } from '../runtime/skill-runtime.js';
import { LocalDeliveryRepository, LocalEventRepository } from '../storage/local-repositories.js';

export type DeliveryRef = { deliveryId: DeliveryId };
export type InitInput = Record<string, never>;
export type CreateDeliveryInput = {
  id: string;
  title: string;
  type: DeliveryType;
};
export type AssessDesignInput = DeliveryRef & { impacts: readonly DesignImpact[]; reason: string };
export type DecideDesignInput = DeliveryRef & { required: boolean; reason: string; approvedBy: string };
export type SelectExecutionInput = DeliveryRef & { method: ExecutionMethod; delegation: ExecutionDelegation; selectedBy: string; reason?: string };
export type ApproveInput = DeliveryRef & { artifact: ApprovalArtifact; approvedBy: string };
export type CommandResult = { ok: true };
export type StatusResult = { delivery: DeliveryMetadata };
export type DeliveryListItem = {
  id: DeliveryId;
  title: string;
  type: DeliveryType;
  state: DeliveryMetadata['state'];
  activity: Activity;
  activeSpec?: { id: SpecId; title: string; state: SpecSummary['state'] };
  specCount: number;
  completedSpecCount: number;
};
export type InvalidDeliveryItem = {
  id: string;
  path: string;
  code: string;
  message: string;
};
export type ListDeliveriesResult = {
  deliveries: DeliveryListItem[];
  invalid: InvalidDeliveryItem[];
};
export type VerificationResult = GateResult & { activity: Activity };
export type NextResult = {
  activity: Activity;
  requiredArtifacts: string[];
  blockers: GateFinding[];
  skillRuntime: ResolvedSkillRuntime;
};
export type DoctorResult = { ok: boolean; findings: AuditFinding[]; fixes: readonly string[] };
export type InspectionResult = {
  delivery: DeliveryMetadata;
  activity: Activity;
  activeSpec: SpecSummary | undefined;
  next: NextResult;
  approvalsCurrent: Record<ApprovalArtifact, boolean>;
};
export type RepairResult = { applied: boolean; actions: readonly string[]; findings: AuditFinding[] };

export type SubmitArtifactInput = {
  deliveryId: DeliveryId;
  kind: ArtifactKind;
  capabilities?: Partial<AgentCapabilities>;
  specId?: SpecId;
  evidence?: { tests?: string[]; build?: string; staticChecks?: string[]; integration?: string[]; regression?: string[]; deliveryAcceptance?: string[] };
};

export type CreateSpecPackInput = {
  deliveryId: DeliveryId;
  id: string;
  title: string;
  dependencies?: string[];
  acceptanceCriteria?: string[];
};

export type SubmissionResult = {
  accepted: boolean;
  advanced: boolean;
  deliveryState: DeliveryMetadata['state'];
  specState?: 'READY' | 'PLAN' | 'CODE' | 'CHECK' | 'DONE';
  findings: GateFinding[];
};

export type SddService = {
  init(input?: InitInput): Promise<CommandResult>;
  createDelivery(input: CreateDeliveryInput): Promise<CommandResult>;
  assessDesign(input: AssessDesignInput): Promise<DesignDecision>;
  decideDesign(input: DecideDesignInput): Promise<CommandResult>;
  selectExecution(input: SelectExecutionInput): Promise<CommandResult>;
  setExecutionDefaults(input: { method?: ExecutionMethod; delegation?: ExecutionDelegation }): Promise<ProjectConfig>;
  createSpecPack(input: CreateSpecPackInput): Promise<CommandResult>;
  listDeliveries(): Promise<ListDeliveriesResult>;
  getStatus(input: DeliveryRef): Promise<StatusResult>;
  approve(input: ApproveInput): Promise<CommandResult>;
  submitArtifact(input: SubmitArtifactInput): Promise<SubmissionResult>;
  getNext(input: DeliveryRef & { capabilities?: Partial<AgentCapabilities> }): Promise<NextResult>;
  verify(input: DeliveryRef): Promise<VerificationResult>;
  verifyRepository(input: { mode: 'hook' | 'ci' }): Promise<AuditResult>;
  doctor(input?: { fix?: boolean }): Promise<DoctorResult>;
  inspect(input: DeliveryRef): Promise<InspectionResult>;
  events(input: DeliveryRef): Promise<WorkflowEvent[]>;
  getConfig(): Promise<ProjectConfig>;
  readArtifact(input: { deliveryId: DeliveryId; kind: ArtifactKind; specId?: SpecId }): Promise<string | undefined>;
  setExecutionStrategy(input: { strategy: ProjectExecutionStrategy }): Promise<ProjectConfig>;
  setCheckPreset(input: { preset: CheckPreset }): Promise<ProjectConfig>;
  repair(input: DeliveryRef & { apply?: boolean }): Promise<RepairResult>;
};

export type ServiceDependencies = { root: string; nodeVersion?: string };

function artifactForActivity(activity: Activity, delivery: DeliveryMetadata): string[] {
  const base = join('sdd', 'deliveries', delivery.id);
  switch (activity) {
    case 'REQUIREMENT': return [join(base, 'requirement.md')];
    case 'DESIGN': return [join(base, 'design.md')];
    case 'SPEC_SPLIT': return [join(base, 'specs')];
    case 'PLAN': return [join(base, 'specs')];
    case 'CODE': return [join(base, 'specs')];
    case 'CHECK': return [join(base, 'specs')];
    case 'DONE': return [];
  }
}

export function createSddService({ root, nodeVersion = process.versions.node }: ServiceDependencies): SddService {
  const deliveries = new LocalDeliveryRepository(root);
  const events = new LocalEventRepository(root);
  const artifacts = new ArtifactStore(root);

  async function getDelivery(id: DeliveryId): Promise<DeliveryMetadata> {
    return deliveries.read(parseDeliveryId(id));
  }

  async function getProjectConfigOrDefault(): Promise<ProjectConfig> {
    try {
      return await readProjectConfig(root);
    } catch (error: unknown) {
      if (error instanceof DomainError && error.code === 'INVALID_PROJECT_CONFIG' && error.message.includes('ENOENT')) {
        return defaultProjectConfig;
      }
      throw error;
    }
  }

  async function evaluate(delivery: DeliveryMetadata): Promise<VerificationResult> {
    const activity = resolveActivity(delivery);
    if (activity === 'REQUIREMENT') return { activity, ...(await evaluateRequirementGate({ delivery, artifacts })) };
    if (activity === 'DESIGN') return { activity, ...(await evaluateDesignGate({ delivery, artifacts })) };
    if (activity === 'SPEC_SPLIT') return { activity, ...(await evaluateSpecGate({ delivery, artifacts })) };
    const activeSpec = delivery.specs.find((spec) => spec.state !== 'DONE');
    if (activity === 'PLAN' && activeSpec) return { activity, ...(await evaluatePlanGate({ delivery, specId: activeSpec.id, artifacts })) };
    if (activity === 'CHECK' && activeSpec) return { activity, ...(await evaluateCheckGate({ delivery, specId: activeSpec.id, artifacts })) };
    if (activity === 'CHECK') return { activity, ...(await evaluateDeliveryCheckGate({ delivery, artifacts })) };
    if (activity === 'DONE') return { activity, ok: true };
    return {
      activity,
      ok: false,
      findings: [{
        code: 'EXECUTION_ACTION_REQUIRED',
        message: 'The active Spec Pack is in CODE and must be implemented through the selected execution runtime.',
        artifact: `${activeSpec?.id ?? 'specs'}/`,
        nextStep: 'Run the implementation logical skill and submit resulting artifacts.',
      }],
    };
  }

  async function nextFor(delivery: DeliveryMetadata, capabilities?: Partial<AgentCapabilities>): Promise<NextResult> {
    const verification = await evaluate(delivery);
    const config = await getProjectConfigOrDefault();
    const requiredArtifacts = artifactForActivity(verification.activity, delivery);
    const context = buildAgentContext({
      delivery, activity: verification.activity, artifacts: requiredArtifacts,
      blockers: verification.ok ? [] : verification.findings,
      capabilities, projectExecution: config.execution, projectChecks: config.checks, logicalSkillOverrides: config.logicalSkills,
    });
    return { activity: verification.activity, requiredArtifacts, blockers: context.blockers, skillRuntime: context.skillRuntime };
  }

  function diagnosticFinding(code: string, message: string, artifact: string, nextStep: string): AuditFinding {
    return { code, message, artifact, nextStep };
  }

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  async function pathExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  async function assertRepairPathsSafe(paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      try {
        const metadata = await lstat(path);
        if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
          throw new DomainError('REPAIR_PATH_UNSAFE', `Repair path must be a real directory: ${path}`);
        }
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
    }
  }

  function nextDeliveryState(delivery: DeliveryMetadata): DeliveryMetadata['state'] | undefined {
    if (delivery.state === 'REQUIREMENT') {
      return delivery.type === 'FEATURE_CHANGE' && delivery.design?.required === false ? 'SPEC' : 'DESIGN';
    }
    if (delivery.state === 'DESIGN') return 'SPEC';
    if (delivery.state === 'SPEC') return 'EXECUTION';
    if (delivery.state === 'CHECK') return 'DONE';
    return undefined;
  }

  async function advanceDelivery(delivery: DeliveryMetadata, nextState: DeliveryMetadata['state']): Promise<DeliveryMetadata> {
    const previousState = delivery.state;
    const advanced = { ...delivery, state: transitionDelivery(previousState, nextState) };
    await deliveries.save(advanced);
    await events.append({
      type: 'delivery.transitioned',
      deliveryId: advanced.id,
      occurredAt: new Date().toISOString(),
      previousState,
      nextState,
    });
    return advanced;
  }

  return {
    async init(): Promise<CommandResult> {
      await initializeProjectConfig(root);
      const inspection = await inspectGitHook(root);
      if (inspection.findings.some(({ code }) => code === 'GIT_REPOSITORY_REQUIRED')) return { ok: true };
      const gitFailure = inspection.findings.find(({ code }) => code === 'GIT_UNAVAILABLE');
      if (gitFailure) throw new DomainError(gitFailure.code, gitFailure.message);
      await installGitHook(root);
      return { ok: true };
    },

    async createDelivery(input): Promise<CommandResult> {
      const id = parseDeliveryId(input.id);
      if (!input.title.trim()) throw new DomainError('DELIVERY_TITLE_REQUIRED', 'Delivery title is required');
      const delivery: DeliveryMetadata = {
        id,
        title: input.title.trim(),
        type: input.type,
        state: 'REQUIREMENT',
        approvals: {},
        specs: [],
      };
      await deliveries.create(delivery);
      await events.append({ type: 'delivery.created', deliveryId: id, occurredAt: new Date().toISOString() });
      return { ok: true };
    },

    async assessDesign(input): Promise<DesignDecision> {
      const delivery = await getDelivery(input.deliveryId);
      if (delivery.type !== 'FEATURE_CHANGE') {
        return { required: true, reason: input.reason, recommendation: 'RECOMMENDED', impacts: [...input.impacts] };
      }
      if (!input.reason.trim()) throw new DomainError('DESIGN_ASSESSMENT_REASON_REQUIRED', 'Design assessment reason is required');
      if (input.impacts.some((impact) => !(designImpacts as readonly string[]).includes(impact))) {
        throw new DomainError('DESIGN_IMPACT_INVALID', 'Design assessment includes an unsupported impact');
      }
      return {
        required: false,
        reason: input.reason.trim(),
        recommendation: input.impacts.length > 0 ? 'RECOMMENDED' : 'NOT_RECOMMENDED',
        impacts: [...input.impacts],
      };
    },

    async decideDesign(input): Promise<CommandResult> {
      const delivery = await getDelivery(input.deliveryId);
      if (delivery.type !== 'FEATURE_CHANGE') {
        throw new DomainError('DESIGN_DECISION_NOT_APPLICABLE', 'Design decisions are only required for feature changes');
      }
      if (!input.reason.trim() || !input.approvedBy.trim()) {
        throw new DomainError('DESIGN_DECISION_INVALID', 'A human Design decision requires a reason and approver');
      }
      const updated: DeliveryMetadata = {
        ...delivery,
        design: { required: input.required, reason: input.reason.trim() },
      };
      await deliveries.save(updated);
      await events.append({
        type: 'design.decided',
        deliveryId: delivery.id,
        occurredAt: new Date().toISOString(),
        metadata: { required: input.required, reason: input.reason.trim(), approvedBy: input.approvedBy.trim(), actorType: 'human' },
      });
      return { ok: true };
    },

    async selectExecution(input): Promise<CommandResult> {
      if (!executionMethods.includes(input.method) || !executionDelegations.includes(input.delegation) || !input.selectedBy.trim()) {
        throw new DomainError('EXECUTION_CHOICE_INVALID', 'A method, delegation and human selector are required.');
      }
      const id = parseDeliveryId(input.deliveryId);
      const lock = join(deliveryDirectory(root, id), '.execution-selection.lock');
      try {
        // mkdir is exclusive across CLI/MCP processes sharing this project.
        await mkdir(lock);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new DomainError('EXECUTION_SELECTION_IN_PROGRESS', 'Execution selection is already in progress. Retry after it finishes. If it was interrupted, inspect the choice and event log before removing the stale .execution-selection.lock directory.');
        }
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') await getDelivery(id);
        throw error;
      }
      try {
        const delivery = await getDelivery(id);
        if (delivery.execution) {
          if (delivery.execution.method === input.method && delivery.execution.delegation === input.delegation) return { ok: true };
          throw new DomainError('EXECUTION_ALREADY_SELECTED', 'This Delivery already has its execution choice.');
        }
        if (delivery.state === 'DONE' || delivery.state === 'CHECK') throw new DomainError('EXECUTION_SELECTION_NOT_ALLOWED', 'Select before completing implementation.');
        const execution = { method: input.method, delegation: input.delegation, selectedBy: input.selectedBy.trim(), selectedAt: new Date().toISOString(), ...(input.reason ? { reason: input.reason } : {}) };
        await deliveries.save({ ...delivery, execution });
        await events.append({ type: 'execution.selected', deliveryId: delivery.id, occurredAt: execution.selectedAt, metadata: { ...execution, actorType: 'human' } });
        return { ok: true };
      } finally {
        await rmdir(lock);
      }
    },

    async setExecutionDefaults(input): Promise<ProjectConfig> {
      if ((input.method !== undefined && !executionMethods.includes(input.method)) || (input.delegation !== undefined && !executionDelegations.includes(input.delegation))) {
        throw new DomainError('EXECUTION_CHOICE_INVALID', 'Unsupported execution defaults.');
      }
      const current = await readProjectConfig(root);
      const updated: ProjectConfig = { ...current, execution: { ...current.execution, ...input } };
      await writeProjectConfig(root, updated);
      return updated;
    },

    async createSpecPack(input): Promise<CommandResult> {
      const delivery = await getDelivery(input.deliveryId);
      if (delivery.state !== 'SPEC') throw new DomainError('SPEC_CREATION_NOT_ALLOWED', 'Spec Packs can only be created while Delivery state is SPEC');
      const id = parseSpecId(input.id);
      if (!input.title.trim()) throw new DomainError('SPEC_TITLE_REQUIRED', 'Spec Pack title is required');
      if (delivery.specs.some((spec) => spec.id === id)) throw new DomainError('SPEC_ID_DUPLICATE', `Spec Pack already exists: ${id}`);
      const dependencies = (input.dependencies ?? []).map(parseSpecId);
      if (dependencies.includes(id)) throw new DomainError('SPEC_SELF_DEPENDENCY', `Spec Pack cannot depend on itself: ${id}`);
      const knownIds = new Set(delivery.specs.map((spec) => spec.id));
      if (dependencies.some((dependency) => !knownIds.has(dependency))) throw new DomainError('SPEC_DEPENDENCY_UNKNOWN', 'Spec Pack dependencies must already exist');
      const acceptanceCriteria = input.acceptanceCriteria ?? [];
      if (acceptanceCriteria.some((criterion) => !/^AC-\d+$/.test(criterion))) throw new DomainError('SPEC_AC_INVALID', 'Acceptance criteria must use AC-<number> identifiers');
      const spec = { id, title: input.title.trim(), state: 'READY' as const, dependencies, acceptanceCriteria };
      const updated = { ...delivery, specs: [...delivery.specs, spec] };
      await artifacts.createSpecTemplate(delivery.id, id, acceptanceCriteria);
      await deliveries.save(updated);
      await events.append({ type: 'spec.created', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { specId: id } });
      return { ok: true };
    },

    async listDeliveries(): Promise<ListDeliveriesResult> {
      const directory = join(root, 'sdd', 'deliveries');
      let entries: Array<{ isDirectory(): boolean; name: string }>;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { deliveries: [], invalid: [] };
        throw error;
      }

      const items: DeliveryListItem[] = [];
      const invalid: InvalidDeliveryItem[] = [];
      const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();

      for (const name of dirs) {
        let parsedId: DeliveryId;
        try {
          parsedId = parseDeliveryId(name);
        } catch (error) {
          invalid.push({
            id: name,
            path: join('sdd', 'deliveries', name),
            code: error instanceof DomainError ? error.code : 'INVALID_DELIVERY_ID',
            message: errorMessage(error),
          });
          continue;
        }
        try {
          const delivery = await deliveries.read(parsedId);
          const activity = resolveActivity(delivery);
          const active = delivery.specs.find((spec) => spec.state !== 'DONE');
          const completedSpecCount = delivery.specs.filter((spec) => spec.state === 'DONE').length;
          items.push({
            id: delivery.id,
            title: delivery.title,
            type: delivery.type,
            state: delivery.state,
            activity,
            ...(active ? { activeSpec: { id: active.id, title: active.title, state: active.state } } : {}),
            specCount: delivery.specs.length,
            completedSpecCount,
          });
        } catch (error) {
          invalid.push({
            id: parsedId,
            path: join('sdd', 'deliveries', parsedId, 'delivery.yaml'),
            code: error instanceof DomainError ? error.code : 'INVALID_DELIVERY_METADATA',
            message: errorMessage(error),
          });
        }
      }

      return { deliveries: items, invalid };
    },

    async getStatus(input): Promise<StatusResult> {
      return { delivery: await getDelivery(input.deliveryId) };
    },

    async approve(input): Promise<CommandResult> {
      const delivery = await getDelivery(input.deliveryId);
      const hash = input.artifact === 'spec'
        ? await artifacts.hashSpecSet(delivery)
        : await artifacts.hash({ deliveryId: delivery.id, kind: input.artifact });
      delivery.approvals[input.artifact] = {
        artifact: input.artifact,
        hash,
        actorType: 'human',
        approvedBy: input.approvedBy,
        approvedAt: new Date().toISOString(),
      };
      await deliveries.save(delivery);
      await events.append({ type: `${input.artifact}.approved`, deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { approvedBy: input.approvedBy, hash } });
      return { ok: true };
    },

    async submitArtifact(input): Promise<SubmissionResult> {
      const delivery = await getDelivery(input.deliveryId);
      if (input.kind === 'requirement' || input.kind === 'design') {
        if (input.specId) throw new DomainError('UNEXPECTED_SPEC_ID', `${input.kind} is a Delivery artifact and cannot have a Spec Pack ID`);
        if ((input.kind === 'requirement' && delivery.state !== 'REQUIREMENT') || (input.kind === 'design' && delivery.state !== 'DESIGN')) {
          throw new DomainError('ARTIFACT_SUBMISSION_NOT_ALLOWED', `Cannot submit ${input.kind} while Delivery state is ${delivery.state}.`);
        }
        const gate = input.kind === 'requirement'
          ? await evaluateRequirementGate({ delivery, artifacts })
          : await evaluateDesignGate({ delivery, artifacts });
        if (!gate.ok) return { accepted: false, advanced: false, deliveryState: delivery.state, findings: gate.findings };
        const hash = await artifacts.hash({ deliveryId: delivery.id, kind: input.kind });
        await events.append({ type: 'artifact.submitted', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { kind: input.kind, hash } });
        const nextState = nextDeliveryState(delivery);
        if (!nextState) return { accepted: true, advanced: false, deliveryState: delivery.state, findings: [] };
        const advanced = await advanceDelivery(delivery, nextState);
        return { accepted: true, advanced: true, deliveryState: advanced.state, findings: [] };
      }
      if (input.kind === 'spec') {
        if (!input.specId) throw new DomainError('SPEC_ID_REQUIRED', 'Spec submission requires a Spec Pack ID');
        const hash = await artifacts.hash({ deliveryId: delivery.id, specId: input.specId, kind: 'spec' });
        await events.append({ type: 'artifact.submitted', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { kind: input.kind, specId: input.specId, hash } });
        const gate = await evaluateSpecGate({ delivery, artifacts });
        if (!gate.ok) return { accepted: false, advanced: false, deliveryState: delivery.state, findings: gate.findings };
        const advanced = await advanceDelivery(delivery, 'EXECUTION');
        return { accepted: true, advanced: true, deliveryState: advanced.state, findings: [] };
      }
      if (input.kind === 'plan') {
        if (!input.specId) throw new DomainError('SPEC_ID_REQUIRED', 'Plan submission requires a Spec Pack ID');
        const spec = delivery.specs.find((candidate) => candidate.id === input.specId);
        if (!spec) throw new DomainError('SPEC_NOT_FOUND', `Spec Pack not found: ${input.specId}`);
        const gate = await evaluatePlanGate({ delivery, specId: spec.id, artifacts });
        if (!gate.ok) return { accepted: false, advanced: false, deliveryState: delivery.state, specState: spec.state, findings: gate.findings };
        const hash = await artifacts.hash({ deliveryId: delivery.id, specId: spec.id, kind: 'plan' });
        await events.append({ type: 'artifact.submitted', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { kind: input.kind, specId: spec.id, hash } });
        if (spec.state !== 'READY') throw new DomainError('PLAN_SUBMISSION_NOT_ALLOWED', 'Plan can only be submitted for a READY Spec Pack');
        const progressed = { ...spec, state: 'CODE' as const };
        const updated = { ...delivery, specs: delivery.specs.map((candidate) => candidate.id === spec.id ? progressed : candidate) };
        await deliveries.save(updated);
        await events.append({ type: 'spec.transitioned', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { specId: spec.id, previousState: 'READY', nextState: 'PLAN' } });
        await events.append({ type: 'spec.transitioned', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { specId: spec.id, previousState: 'PLAN', nextState: 'CODE' } });
        return { accepted: true, advanced: true, deliveryState: updated.state, specState: 'CODE', findings: [] };
      }
      if (input.kind === 'check') {
        if (!input.specId) {
          if (delivery.state !== 'CHECK') throw new DomainError('DELIVERY_CHECK_NOT_ALLOWED', 'Delivery Check can only be submitted while Delivery state is CHECK');
          const gate = await evaluateDeliveryCheckGate({ delivery, artifacts, evidence: input.evidence });
          if (!gate.ok) return { accepted: false, advanced: false, deliveryState: delivery.state, findings: gate.findings };
          const hash = await artifacts.hash({ deliveryId: delivery.id, kind: 'check' });
          await events.append({ type: 'artifact.submitted', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { kind: input.kind, hash } });
          const advanced = await advanceDelivery(delivery, 'DONE');
          await events.append({ type: 'delivery.completed', deliveryId: advanced.id, occurredAt: new Date().toISOString() });
          return { accepted: true, advanced: true, deliveryState: advanced.state, findings: [] };
        }
        const spec = delivery.specs.find((candidate) => candidate.id === input.specId);
        if (!spec) throw new DomainError('SPEC_NOT_FOUND', `Spec Pack not found: ${input.specId}`);
        if (spec.state !== 'CODE') throw new DomainError('CHECK_SUBMISSION_NOT_ALLOWED', 'Check can only be submitted for a CODE Spec Pack');
        const checkSnapshot = await artifacts.read({ deliveryId: delivery.id, specId: spec.id, kind: 'check' });
        const hash = sha256(checkSnapshot);
        await events.append({ type: 'artifact.submitted', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { kind: input.kind, specId: spec.id, hash } });
        const evidence = input.evidence;
        const evidenceFindings: GateFinding[] = [];
        if (!evidence?.tests?.length) evidenceFindings.push({ code: 'CHECK_TEST_EVIDENCE_MISSING', message: 'Check requires test evidence.', artifact: `${spec.id}/check.md`, nextStep: 'Provide at least one test evidence item.' });
        if (!evidence?.build) evidenceFindings.push({ code: 'CHECK_BUILD_EVIDENCE_MISSING', message: 'Check requires build evidence.', artifact: `${spec.id}/check.md`, nextStep: 'Provide build evidence.' });
        if (!evidence?.staticChecks?.length) evidenceFindings.push({ code: 'CHECK_STATIC_EVIDENCE_MISSING', message: 'Check requires static-check evidence.', artifact: `${spec.id}/check.md`, nextStep: 'Provide static-check evidence.' });
        if (reviewCapabilityFor(input.capabilities) === 'unsupported') evidenceFindings.push({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE', message: 'The host explicitly reports no independent review subagent capability.', artifact: `${spec.id}/check.md`, nextStep: 'Use a host with independent subagent review support; self-review is not a substitute.' });
        const gate = await evaluateCheckGate({ delivery, specId: spec.id, artifacts, checkSnapshot });
        const findings = [...(gate.ok ? [] : gate.findings), ...evidenceFindings];
        const nextSpecState = findings.length === 0 ? 'DONE' as const : 'CODE' as const;
        const updated = { ...delivery, specs: delivery.specs.map((candidate) => candidate.id === spec.id ? { ...candidate, state: nextSpecState, ...(findings.length === 0 ? { reviewCheckHash: hash } : {}) } : candidate) };
        if (findings.length === 0) {
          await events.append({ type: 'spec.reviewed', deliveryId: updated.id, occurredAt: new Date().toISOString(), metadata: { specId: spec.id, hash } });
          await events.append({ type: 'spec.transitioned', deliveryId: updated.id, occurredAt: new Date().toISOString(), metadata: { specId: spec.id, previousState: 'CODE', nextState: 'CHECK' } });
          await events.append({ type: 'spec.transitioned', deliveryId: updated.id, occurredAt: new Date().toISOString(), metadata: { specId: spec.id, previousState: 'CHECK', nextState: 'DONE' } });
        }
        if (findings.length === 0 && updated.specs.every((candidate) => candidate.state === 'DONE')) {
          updated.state = transitionDelivery(updated.state, 'CHECK');
          await events.append({ type: 'delivery.transitioned', deliveryId: updated.id, occurredAt: new Date().toISOString(), previousState: 'EXECUTION', nextState: 'CHECK' });
        }
        await deliveries.save(updated);
        if (findings.length > 0) {
          await events.append({ type: 'check.failed', deliveryId: updated.id, occurredAt: new Date().toISOString(), metadata: { specId: spec.id } });
        }
        return { accepted: findings.length === 0, advanced: findings.length === 0, deliveryState: updated.state, specState: nextSpecState, findings };
      }
      throw new DomainError('SUBMISSION_KIND_UNSUPPORTED', `Submission kind is not implemented: ${input.kind}`);
    },

    async verify(input): Promise<VerificationResult> {
      const delivery = await getDelivery(input.deliveryId);
      const [verification, audit] = await Promise.all([
        evaluate(delivery),
        auditDelivery({ root, delivery, mode: 'normal' }),
      ]);
      const findings: AuditFinding[] = [
        ...(verification.ok ? [] : verification.findings),
        ...audit.findings,
      ];
      return findings.length === 0 ? verification : { activity: verification.activity, ok: false, findings };
    },

    async verifyRepository(input): Promise<AuditResult> {
      return auditRepository({ root, mode: input.mode });
    },

    async doctor(input = {}): Promise<DoctorResult> {
      const findings: AuditFinding[] = [];
      const fixes: string[] = [];
      const [nodeMajor = 0, nodeMinor = 0] = nodeVersion.split('.').map(Number);
      if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 12)) {
        findings.push(diagnosticFinding(
          'NODE_VERSION_UNSUPPORTED',
          `Team SDD requires Node.js 22.12 or newer; found ${nodeVersion}.`,
          'node',
          'Install Node.js 22.12 or newer and rerun Team SDD diagnostics.',
        ));
      }

      let projectConfig: ProjectConfig | undefined;
      try {
        projectConfig = await readProjectConfig(root);
      } catch (error) {
        findings.push(diagnosticFinding(
          'PROJECT_CONFIG_INVALID',
          errorMessage(error),
          join('.sdd', 'config.yaml'),
          'Run sdd init or correct the Team SDD project configuration.',
        ));
      }

      const activeCheckPreset = projectConfig ? (detectCheckPreset(projectConfig.checks) ?? 'node') : 'node';
      if (activeCheckPreset === 'node') {
        try {
          const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
          for (const command of ['test', 'typecheck', 'build']) {
            if (typeof packageJson.scripts?.[command] !== 'string') {
              findings.push(diagnosticFinding(
                'PACKAGE_COMMAND_MISSING',
                `The package command ${command} is not configured.`,
                'package.json',
                `Add the ${command} package script before running Team SDD CI verification.`,
              ));
            }
          }
        } catch (error) {
          findings.push(diagnosticFinding(
            'PACKAGE_MANIFEST_INVALID',
            `Unable to inspect package commands: ${errorMessage(error)}`,
            'package.json',
            'Restore a readable package.json with test, typecheck, and build scripts.',
          ));
        }
      } else {
        const manifestCheck = await inspectPresetManifest(root, activeCheckPreset);
        if (manifestCheck) findings.push(manifestCheck);
      }

      let installedAgents: AgentSelection = [];
      let sharedInstalled = false;
      try {
        ({ agents: installedAgents, shared: sharedInstalled } = await installedAgentSelection(root));
      } catch (error) {
        findings.push(diagnosticFinding(
          error instanceof DomainError ? error.code : 'AGENT_INSTALL_MANIFEST_INVALID',
          errorMessage(error),
          join('.sdd', 'runtime', 'agent-installations.json'),
          'Run sdd agents sync --agents <selection> after restoring the Team SDD installation manifest.',
        ));
      }
      if (installedAgents.length > 0) {
        if (!await isRegularRuntimeFile(root)) {
          findings.push(diagnosticFinding(
            'PROJECT_PACKAGE_MISSING',
            'Project-local @zbp/sdd MCP runtime is missing or unsafe.',
            join('node_modules', '@zbp', 'sdd', 'dist', 'mcp-server.js'),
            'Run npx @zbp/sdd init --agents <selection> --install.',
          ));
        }
        if (installedAgents.some((agent) => agent === 'claude' || agent === 'codebuddy')) {
          try {
            const raw = await readFile(join(root, '.mcp.json'), 'utf8');
            const config = JSON.parse(raw) as { mcpServers?: Record<string, unknown> };
            if (!config.mcpServers?.['team-sdd']) throw new Error('team-sdd MCP server is missing');
          } catch (error) {
            findings.push(diagnosticFinding(
              'MCP_SERVER_MISSING',
              `Project MCP server is missing or invalid: ${errorMessage(error)}`,
              '.mcp.json',
              'Run sdd agents sync --agents <selection>.',
            ));
          }
        }
        if (installedAgents.includes('claude')) {
          try {
            const raw = await readFile(join(root, '.claude', 'settings.json'), 'utf8');
            const settings = JSON.parse(raw) as unknown;
            if (!hasTeamSddClaudeGuardHook(settings)) throw new Error('Team SDD PreToolUse guard hook is missing');
          } catch (error) {
            findings.push(diagnosticFinding(
              'CLAUDE_GUARD_HOOK_MISSING',
              `Claude PreToolUse guard hook is missing or invalid: ${errorMessage(error)}`,
              '.claude/settings.json',
              'Run sdd agents sync --agents claude.',
            ));
          }
        }
        if (installedAgents.includes('cursor')) {
          try {
            const raw = await readFile(join(root, '.cursor', 'mcp.json'), 'utf8');
            const config = JSON.parse(raw) as { mcpServers?: Record<string, unknown> };
            if (!config.mcpServers?.['team-sdd']) throw new Error('team-sdd Cursor MCP server is missing');
          } catch (error) {
            findings.push(diagnosticFinding(
              'CURSOR_MCP_SERVER_MISSING',
              `Cursor MCP server is missing or invalid: ${errorMessage(error)}`,
              '.cursor/mcp.json',
              'Run sdd agents sync --agents cursor.',
            ));
          }
        }
      }

      if (sharedInstalled || installedAgents.length > 0) {
        try {
          const inspections = await createProjectAgentInstaller().inspect({ root, agents: installedAgents });
          for (const inspection of inspections) {
            if (inspection.status !== 'present') {
              findings.push(diagnosticFinding(
                inspection.path.startsWith('.agents/skills/') ? 'SHARED_SKILL_UNAVAILABLE' : 'AGENT_ADAPTER_MISSING',
                `Team SDD file is ${inspection.status}: ${inspection.path}`,
                inspection.path,
                inspection.path.startsWith('.agents/skills/') ? 'Run sdd agents sync; preserve any local edits before syncing.' : 'Run sdd agents sync --agents <selection>.',
              ));
            }
          }
        } catch (error) {
          findings.push(diagnosticFinding(
            error instanceof DomainError ? error.code : 'AGENT_ADAPTER_MISSING',
            errorMessage(error),
            '.sdd/runtime/agent-installations.json',
            'Run sdd agents sync --agents <selection> after restoring safe project paths.',
          ));
        }
      }

      let hookInspection = await inspectGitHook(root);
      const fixableHookCodes = new Set(['GIT_HOOK_MISSING', 'GIT_HOOK_INVALID', 'GIT_HOOKS_PATH_INVALID']);
      const hasHookConflict = hookInspection.findings.some(({ code }) => code === 'GIT_HOOK_CONFLICT');
      if (input.fix && !hasHookConflict && hookInspection.findings.some(({ code }) => fixableHookCodes.has(code))) {
        const hookWasMissing = hookInspection.findings.some(({ code }) => code === 'GIT_HOOK_MISSING' || code === 'GIT_HOOK_INVALID');
        const pathWasInvalid = hookInspection.findings.some(({ code }) => code === 'GIT_HOOKS_PATH_INVALID');
        try {
          await installGitHook(root);
          if (hookWasMissing) fixes.push('.githooks/pre-commit');
          if (pathWasInvalid) fixes.push('core.hooksPath=.githooks');
        } catch (error) {
          findings.push(diagnosticFinding(
            error instanceof DomainError ? error.code : 'GIT_HOOK_INSTALL_FAILED',
            errorMessage(error),
            '.githooks/pre-commit',
            'Restore Git access and rerun doctor with fix enabled.',
          ));
        }
        hookInspection = await inspectGitHook(root);
      }
      findings.push(...hookInspection.findings);

      return { ok: findings.length === 0, findings, fixes };
    },

    async inspect(input): Promise<InspectionResult> {
      const delivery = await getDelivery(input.deliveryId);
      const activity = resolveActivity(delivery);
      const activeSpec = delivery.specs.find((spec) => spec.state !== 'DONE');
      const approvalsCurrent: Record<ApprovalArtifact, boolean> = {
        requirement: false,
        design: false,
        spec: false,
      };
      for (const artifact of ['requirement', 'design', 'spec'] as const) {
        const approval = delivery.approvals[artifact];
        if (!approval) continue;
        try {
          const hash = artifact === 'spec'
            ? await artifacts.hashSpecSet(delivery)
            : await artifacts.hash({ deliveryId: delivery.id, kind: artifact });
          approvalsCurrent[artifact] = hash === approval.hash;
        } catch {
          approvalsCurrent[artifact] = false;
        }
      }
      const next = await nextFor(delivery);
      return { delivery, activity, activeSpec, next, approvalsCurrent };
    },

    async events(input): Promise<WorkflowEvent[]> {
      return events.read(parseDeliveryId(input.deliveryId));
    },

    async getConfig(): Promise<ProjectConfig> {
      return readProjectConfig(root);
    },

    async readArtifact(input): Promise<string | undefined> {
      try {
        return await artifacts.read(input);
      } catch {
        return undefined;
      }
    },

    async setExecutionStrategy(input): Promise<ProjectConfig> {
      if (!(['auto', 'inline', 'subagent'] as readonly unknown[]).includes(input.strategy)) {
        throw new DomainError('EXECUTION_STRATEGY_UNSUPPORTED', `Unsupported execution strategy: ${String(input.strategy)}`);
      }
      const current = await readProjectConfig(root);
      const updated: ProjectConfig = { ...current, execution: { ...current.execution, delegation: input.strategy } };
      await writeProjectConfig(root, updated);
      return updated;
    },

    async setCheckPreset(input): Promise<ProjectConfig> {
      if (!(checkPresetNames as readonly unknown[]).includes(input.preset)) {
        throw new DomainError('CHECK_PRESET_UNSUPPORTED', `Unsupported check preset: ${String(input.preset)}. Use one of: ${checkPresetNames.join(', ')}`);
      }
      const current = await readProjectConfig(root);
      const updated: ProjectConfig = { ...current, checks: checkPresets[input.preset] };
      await writeProjectConfig(root, updated);
      return updated;
    },

    async repair(input): Promise<RepairResult> {
      const deliveryId = parseDeliveryId(input.deliveryId);
      const safetyPaths = [
        join(root, '.sdd'),
        join(root, 'sdd'),
        join(root, 'sdd', 'deliveries'),
        join(root, 'sdd', 'deliveries', deliveryId),
        join(root, 'sdd', 'deliveries', deliveryId, 'specs'),
      ];
      await assertRepairPathsSafe(safetyPaths);
      const relativePaths = [
        '.sdd',
        join('sdd', 'deliveries', deliveryId),
        join('sdd', 'deliveries', deliveryId, 'specs'),
      ];
      const actions: string[] = [];
      for (const relativePath of relativePaths) {
        if (!(await pathExists(join(root, relativePath)))) actions.push(relativePath.replaceAll('\\', '/'));
      }
      if (input.apply) {
        for (const relativePath of actions) {
          await mkdir(join(root, relativePath), { recursive: true, mode: 0o755 });
        }
      }
      return { applied: input.apply === true, actions, findings: [] };
    },

    async getNext(input): Promise<NextResult> {
      const delivery = await getDelivery(input.deliveryId);
      return nextFor(delivery, input.capabilities);
    },
  };
}

async function installedAgentSelection(root: string): Promise<{ agents: AgentSelection; shared: boolean }> {
  const manifestPath = join(root, '.sdd', 'runtime', 'agent-installations.json');
  try {
    const metadata = await lstat(manifestPath);
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      throw new DomainError('AGENT_INSTALL_MANIFEST_INVALID', 'Team SDD Agent installation manifest must be a real file.');
    }
    const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as { version?: unknown; files?: Record<string, { agent?: unknown }> };
    if (parsed.version !== 1 || !parsed.files || typeof parsed.files !== 'object') {
      throw new DomainError('AGENT_INSTALL_MANIFEST_INVALID', 'Team SDD Agent installation manifest is invalid.');
    }
    const selected = new Set<AgentName>();
    for (const record of Object.values(parsed.files)) {
      if ((agentNames as readonly string[]).includes(record.agent as string)) selected.add(record.agent as AgentName);
    }
    return { agents: agentNames.filter((agent) => selected.has(agent)), shared: Object.values(parsed.files).some((record) => record.agent === 'shared') };
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { agents: [], shared: false };
    throw error;
  }
}

async function isRegularRuntimeFile(root: string): Promise<boolean> {
  try {
    const metadata = await lstat(join(root, 'node_modules', '@zbp', 'sdd', 'dist', 'mcp-server.js'));
    return metadata.isFile() && !metadata.isSymbolicLink();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function inspectPresetManifest(root: string, preset: Exclude<CheckPreset, 'node'>): Promise<AuditFinding | undefined> {
  const candidates: Record<Exclude<CheckPreset, 'node'>, { files: readonly string[]; artifact: string }> = {
    maven: { files: ['pom.xml'], artifact: 'pom.xml' },
    gradle: { files: ['build.gradle', 'build.gradle.kts'], artifact: 'build.gradle' },
    go: { files: ['go.mod'], artifact: 'go.mod' },
    python: { files: ['pyproject.toml', 'requirements.txt', 'setup.py'], artifact: 'pyproject.toml' },
    dotnet: { files: [], artifact: '*.csproj' },
  };
  const spec = candidates[preset];
  let foundManifest = false;
  if (preset === 'dotnet') {
    try {
      const entries = await readdir(root);
      foundManifest = entries.some((name) => name.endsWith('.csproj') || name.endsWith('.sln'));
    } catch {
      foundManifest = false;
    }
  } else {
    for (const file of spec.files) {
      try {
        await access(join(root, file));
        foundManifest = true;
        break;
      } catch {
        // try next candidate
      }
    }
  }
  if (!foundManifest) {
    return {
      code: 'PROJECT_MANIFEST_MISSING',
      message: `Check preset ${preset} expects a project manifest (${spec.artifact}) in the repository root.`,
      artifact: spec.artifact,
      nextStep: `Add ${spec.artifact} or switch checks.preset with sdd config set checks.preset <node|maven|gradle|go|python|dotnet>.`,
    };
  }
  if (preset === 'gradle') {
    const wrapperName = gradleWrapperFile();
    try {
      const metadata = await lstat(join(root, wrapperName));
      if (!metadata.isFile() || (process.platform !== 'win32' && (metadata.mode & 0o111) === 0)) {
        return {
          code: 'PROJECT_WRAPPER_MISSING',
          message: `Check preset gradle requires an executable ./${wrapperName} wrapper in the repository root.`,
          artifact: wrapperName,
          nextStep: `Generate the Gradle Wrapper (gradle wrapper) and ensure ./${wrapperName} is executable before running Team SDD CI verification.`,
        };
      }
    } catch {
      return {
        code: 'PROJECT_WRAPPER_MISSING',
        message: `Check preset gradle requires ./${wrapperName} in the repository root.`,
        artifact: wrapperName,
        nextStep: `Generate the Gradle Wrapper (gradle wrapper) and ensure ./${wrapperName} is executable before running Team SDD CI verification.`,
      };
    }
  }
  return undefined;
}
