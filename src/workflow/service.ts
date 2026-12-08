import { applySpecMutationArtifacts, specMarkdownWithMetadata } from './spec-mutation-artifacts.js';
import { clearExpiredWorkflowLock, expiredWorkflowLock, listAbandonedWorkflowStaging, withWorkflowLock } from './mutation-lock.js';
import { markWorkflowWrite, recoverWorkflowWrite } from './workflow-write.js';
import { buildAgentContext } from '../runtime/agent-context.js';
import { randomUUID } from 'node:crypto';
import { access, lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ArtifactStore, deliveryDirectory, sha256, specDirectory, type ArtifactKind } from '../artifacts/artifact-store.js';
import { auditDelivery, auditRepository, findInterruptedWorkflowWrite } from '../audit/repository-audit.js';
import type { AuditFinding, AuditResult } from '../audit/types.js';
import { checkPresetNames, checkPresets, defaultMinimumConfirmation, defaultProjectConfig, detectCheckPreset, detectProjectCheckPresets, gradleWrapperFile, initializeProjectConfig, projectCheckManifests, readProjectConfig, writeProjectConfig, type CheckPreset, type InitializedChecks, type ProjectConfig, type ProjectExecutionStrategy } from '../config/project-config.js';
import { DomainError } from '../domain/errors.js';
import { transitionDelivery, transitionSpec } from '../domain/transitions.js';
import { approvalConfirmations, meetsMinimumConfirmation, type Approval, type ApprovalConfirmation, designImpacts, parseDeliveryId, parseSpecId, type ApprovalArtifact, type DeliveryId, type DeliveryMetadata, type DeliveryType, type DesignDecision, type DesignImpact, type ExecutionMethod, type ExecutionDelegation, type SpecId, type SpecSummary, type WorkflowEvent } from '../domain/types.js';
import { evaluateDesignGate, evaluateRequirementGate } from '../gates/requirements.js';
import { evaluateCheckGate, evaluateDeliveryCheckGate, evaluatePlanGate, evaluateSpecGate, extractSpecAcceptanceCriteria, findDependencyCycle, hasPassingSpecEvidence } from '../gates/specs.js';
import type { GateFinding, GateResult } from '../gates/types.js';
import { inspectGitHook, installGitHook } from '../integrations/git-hook.js';
import { agentNames, createProjectAgentInstaller, hasTeamSddClaudeGuardHook, type AgentName, type AgentSelection } from '../agents/index.js';
import { projectApprovalAutoAllowPaths } from '../agents/approval-permissions.js';
import { resolveActivity, type Activity } from '../runtime/next-context.js';
import { executionMethods, executionDelegations } from '../domain/types.js';
import { reviewCapabilityFor, type AgentCapabilities } from '../runtime/capabilities.js';
import type { ResolvedSkillRuntime } from '../runtime/skill-runtime.js';
import { LocalDeliveryRepository, LocalEventRepository } from '../storage/local-repositories.js';
import { markdownSections, visibleMarkdown } from '../markdown/structure.js';
import { assertProjectPath } from '../storage/project-paths.js';

const fixableHookCodes = new Set(['GIT_HOOK_MISSING', 'GIT_HOOK_INVALID', 'GIT_HOOKS_PATH_INVALID']);

export type DeliveryRef = { deliveryId: DeliveryId };
export type InitInput = { checksPreset?: CheckPreset };
export type CreateDeliveryInput = {
  id?: string;
  title: string;
  type: DeliveryType;
};
export type AssessDesignInput = DeliveryRef & { impacts: readonly DesignImpact[]; reason: string };
export type DecideDesignInput = DeliveryRef & { required: boolean; reason: string; approvedBy: string; confirmation: ApprovalConfirmation };
export type SelectExecutionInput = DeliveryRef & { method: ExecutionMethod; delegation: ExecutionDelegation; selectedBy: string; reason?: string };
export type ApprovalRef = DeliveryRef & { artifact: ApprovalArtifact };
export type ApproveInput = ApprovalRef & {
  approvedBy: string;
  confirmation: ApprovalConfirmation;
  expectedHash?: Approval['hash'];
};
export type ApprovalPreview = ApprovalRef & {
  hash: Approval['hash'];
  paths: string[];
  deliveryTitle: string;
  state: DeliveryMetadata['state'];
  existing?: Approval;
  existingCurrent: boolean;
};
export type CommandResult = { ok: true };
export type InitResult = CommandResult & { checks: InitializedChecks };
export type CreateDeliveryResult = CommandResult & { deliveryId: DeliveryId };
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
  deliveryId: DeliveryId;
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

export type SpecPackRef = DeliveryRef & { id: SpecId };
export type UpdateSpecPackInput = SpecPackRef & Partial<Omit<CreateSpecPackInput, keyof SpecPackRef>>;

export type SubmissionResult = {
  accepted: boolean;
  advanced: boolean;
  deliveryState: DeliveryMetadata['state'];
  specState?: 'READY' | 'PLAN' | 'CODE' | 'CHECK' | 'DONE';
  findings: GateFinding[];
};

export type SddService = {
  init(input?: InitInput): Promise<InitResult>;
  createDelivery(input: CreateDeliveryInput): Promise<CreateDeliveryResult>;
  assessDesign(input: AssessDesignInput): Promise<DesignDecision>;
  decideDesign(input: DecideDesignInput): Promise<CommandResult>;
  selectExecution(input: SelectExecutionInput): Promise<CommandResult>;
  setExecutionDefaults(input: { method?: ExecutionMethod; delegation?: ExecutionDelegation }): Promise<ProjectConfig>;
  createSpecPack(input: CreateSpecPackInput): Promise<CommandResult>;
  updateSpecPack(input: UpdateSpecPackInput): Promise<CommandResult>;
  removeSpecPack(input: SpecPackRef): Promise<CommandResult>;
  listDeliveries(): Promise<ListDeliveriesResult>;
  getStatus(input: Partial<DeliveryRef>): Promise<StatusResult>;
  previewApproval(input: ApprovalRef): Promise<ApprovalPreview>;
  approve(input: ApproveInput): Promise<CommandResult>;
  submitArtifact(input: SubmitArtifactInput): Promise<SubmissionResult>;
  getNext(input: Partial<DeliveryRef> & { capabilities?: Partial<AgentCapabilities> }): Promise<NextResult>;
  verify(input: DeliveryRef): Promise<VerificationResult>;
  verifyRepository(input: { mode: 'hook' | 'ci'; strictActive?: boolean }): Promise<AuditResult>;
  doctor(input?: { fix?: boolean }): Promise<DoctorResult>;
  inspect(input: DeliveryRef & { config?: ProjectConfig }): Promise<InspectionResult>;
  events(input: DeliveryRef): Promise<WorkflowEvent[]>;
  getConfig(): Promise<ProjectConfig>;
  readArtifact(input: { deliveryId: DeliveryId; kind: ArtifactKind; specId?: SpecId }): Promise<string | undefined>;
  /** @deprecated Use setExecutionDefaults with delegation. */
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
    case 'CHECK': return [join(base, delivery.state === 'CHECK' ? 'check.md' : 'specs')];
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

  async function readDirectoryEntries(directory: string) {
    await assertProjectPath(root, directory, 'directory');
    try {
      return await readdir(directory, { withFileTypes: true });
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  async function nextNumberedDeliveryId(): Promise<DeliveryId> {
    const [deliveryEntries, eventEntries] = await Promise.all([
      readDirectoryEntries(join(root, 'sdd', 'deliveries')),
      readDirectoryEntries(join(root, '.sdd', 'events')),
    ]);
    const names = [
      ...deliveryEntries.map(({ name }) => name),
      ...eventEntries.filter(({ name }) => name.endsWith('.jsonl')).map(({ name }) => name.slice(0, -6)),
    ];
    let highest = 0n;
    for (const name of names) {
      const match = /^DLV-(\d+)$/i.exec(name);
      if (!match) continue;
      const number = BigInt(match[1]!);
      if (number > highest) highest = number;
    }
    return parseDeliveryId(`DLV-${String(highest + 1n).padStart(3, '0')}`);
  }

  async function listDeliveries(): Promise<ListDeliveriesResult> {
    const entries = await readDirectoryEntries(join(root, 'sdd', 'deliveries'));
    const items: DeliveryListItem[] = [];
    const invalid: InvalidDeliveryItem[] = [];
    const dirs = entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => entry.name).sort();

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
  }

  async function resolveDeliveryId(deliveryId: DeliveryId | undefined): Promise<DeliveryId> {
    if (deliveryId !== undefined) return parseDeliveryId(deliveryId);

    const { deliveries, invalid } = await listDeliveries();
    const active = deliveries.filter(({ state }) => state !== 'DONE');
    const unreadable = invalid.filter(({ code }) => code !== 'INVALID_DELIVERY_ID');
    if (unreadable.length > 0) {
      throw new DomainError('ACTIVE_DELIVERY_UNDETERMINED', `Cannot determine the active Delivery because some metadata is unreadable: ${unreadable.map(({ id }) => id).join(', ')}. Run sdd list or provide a Delivery ID explicitly.`);
    }
    if (active.length === 0) {
      throw new DomainError('NO_ACTIVE_DELIVERY', 'No unfinished Delivery found. Use sdd new to create one or sdd list to find a completed Delivery ID.');
    }
    if (active.length > 1) {
      throw new DomainError('AMBIGUOUS_ACTIVE_DELIVERY', `Multiple unfinished Deliveries: ${active.map(({ id }) => id).join(', ')}. Run sdd list for details and provide a Delivery ID explicitly.`);
    }
    return active[0]!.id;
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

  async function requireApprovalConfirmation(confirmation: ApprovalConfirmation): Promise<void> {
    if (!approvalConfirmations.includes(confirmation)) {
      throw new DomainError('APPROVAL_CONFIRMATION_REQUIRED', 'A supported approval confirmation method is required.');
    }
    const minimum = (await getProjectConfigOrDefault()).approval?.minimumConfirmation ?? defaultMinimumConfirmation;
    if (!meetsMinimumConfirmation(confirmation, minimum)) {
      const alternatives = minimum === 'strong' ? 'an MCP confirmation form or an interactive terminal' : 'an MCP confirmation form, host permission prompt, or interactive terminal';
      throw new DomainError('APPROVAL_CONFIRMATION_TOO_WEAK', `The project requires ${minimum} confirmation. Use ${alternatives}.`);
    }
  }

  async function approvalSnapshot(delivery: DeliveryMetadata, artifact: ApprovalArtifact) {
    if (artifact !== 'requirement' && artifact !== 'design' && artifact !== 'spec') {
      throw new DomainError('APPROVAL_ARTIFACT_INVALID', 'Approve only requirement, design, or spec artifacts.');
    }
    if (delivery.state === 'DONE') throw new DomainError('APPROVAL_NOT_ALLOWED', 'A completed Delivery cannot be reapproved.');
    if (artifact === 'spec' && delivery.specs.length === 0) {
      throw new DomainError('SPEC_PACK_MISSING', 'Create at least one Spec Pack before approving the Spec set.');
    }
    const reference = { deliveryId: delivery.id, kind: artifact };
    return artifact === 'spec'
      ? { hash: await artifacts.hashSpecSet(delivery), paths: delivery.specs.map(({ id }) => artifacts.path({ ...reference, specId: id })) }
      : { hash: await artifacts.hash(reference), paths: [artifacts.path(reference)] };
  }

  // PLAN and CHECK can still appear in metadata from earlier or interrupted workflows.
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

  async function nextFor(delivery: DeliveryMetadata, capabilities?: Partial<AgentCapabilities>, projectConfig?: ProjectConfig): Promise<NextResult> {
    const verification = await evaluate(delivery);
    const config = projectConfig ?? await getProjectConfigOrDefault();
    const requiredArtifacts = artifactForActivity(verification.activity, delivery);
    const context = buildAgentContext({
      delivery, activity: verification.activity, artifacts: requiredArtifacts,
      blockers: verification.ok ? [] : verification.findings,
      capabilities, projectExecution: config.execution, projectChecks: config.checks, logicalSkillOverrides: config.logicalSkills,
    });
    return { deliveryId: delivery.id, activity: verification.activity, requiredArtifacts, blockers: context.blockers, skillRuntime: context.skillRuntime };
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

  async function recordWorkflowWrite(before: DeliveryMetadata, after: DeliveryMetadata, history: WorkflowEvent[]): Promise<void> {
    const batch = markWorkflowWrite(before, after, history);
    await events.appendMany(before.id, batch);
    if (!await applySpecMutationArtifacts(root, before.id, batch, true)) {
      throw new DomainError('WORKFLOW_REPAIR_UNSAFE', 'Spec artifacts changed during the workflow operation. Inspect the artifacts and event log.');
    }
    await deliveries.save(after);
  }

  async function advanceDelivery(
    delivery: DeliveryMetadata,
    nextState: DeliveryMetadata['state'],
    submission: WorkflowEvent,
  ): Promise<DeliveryMetadata> {
    const previousState = delivery.state;
    const advanced = { ...delivery, state: transitionDelivery(previousState, nextState) };
    const identity = { deliveryId: delivery.id, occurredAt: submission.occurredAt };
    const history: WorkflowEvent[] = [submission, { ...identity, type: 'delivery.transitioned', previousState, nextState }];
    if (nextState === 'DONE') history.push({ ...identity, type: 'delivery.completed' });
    await recordWorkflowWrite(delivery, advanced, history);
    return advanced;
  }

  async function withDeliveryMutation<T>(id: DeliveryId, operation: (staging: string) => Promise<T>, createDirectory = false): Promise<T> {
    const directory = deliveryDirectory(root, id);
    await assertProjectPath(root, directory, 'directory');
    if (createDirectory) await mkdir(directory, { recursive: true });
    if (!createDirectory && !await pathExists(directory)) await getDelivery(id);
    return withWorkflowLock(root, directory, id, operation);
  }

  function deliveryMutation<I extends DeliveryRef, T>(operation: (input: I) => Promise<T>): (input: I) => Promise<T> {
    return (input) => withDeliveryMutation(parseDeliveryId(input.deliveryId), async () => {
      const delivery = await getDelivery(input.deliveryId);
      if (recoverWorkflowWrite(delivery, await events.read(delivery.id))) {
        throw new DomainError('WORKFLOW_WRITE_INTERRUPTED', `Run sdd repair ${delivery.id} --apply before changing this Delivery.`);
      }
      return operation(input);
    });
  }

  async function setExecutionDefaults(input: { method?: ExecutionMethod; delegation?: ExecutionDelegation }): Promise<ProjectConfig> {
    if ((input.method !== undefined && !executionMethods.includes(input.method)) || (input.delegation !== undefined && !executionDelegations.includes(input.delegation))) {
      throw new DomainError('EXECUTION_CHOICE_INVALID', 'Unsupported execution defaults.');
    }
    const current = await readProjectConfig(root);
    const updated: ProjectConfig = { ...current, execution: {
      method: input.method ?? current.execution.method,
      delegation: input.delegation ?? current.execution.delegation,
    } };
    await writeProjectConfig(root, updated);
    return updated;
  }

  function specDependencies(delivery: DeliveryMetadata, id: SpecId, input: readonly string[]): SpecId[] {
    const dependencies = [...new Set(input.map(parseSpecId))];
    if (dependencies.includes(id)) throw new DomainError('SPEC_SELF_DEPENDENCY', `Spec Pack cannot depend on itself: ${id}`);
    const knownIds = new Set(delivery.specs.map((spec) => spec.id));
    if (dependencies.some((dependency) => !knownIds.has(dependency))) {
      throw new DomainError('SPEC_DEPENDENCY_UNKNOWN', 'Spec Pack dependencies must already exist');
    }
    return dependencies;
  }

  function criteriaIds(criteria: readonly string[]): string[] {
    if (criteria.some((criterion) => !/^AC-\d+$/.test(criterion))) throw new DomainError('SPEC_AC_INVALID', 'Acceptance criteria must use AC-<number> identifiers');
    return [...new Set(criteria)];
  }

  return {
    async init(input): Promise<InitResult> {
      const inspection = await inspectGitHook(root);
      const outsideGit = inspection.findings.some(({ code }) => code === 'GIT_REPOSITORY_REQUIRED');
      if (!outsideGit) {
        const blocker = inspection.findings.find(({ code }) => !fixableHookCodes.has(code));
        if (blocker) throw new DomainError(blocker.code, blocker.message);
      }
      const checks = await initializeProjectConfig(root, input?.checksPreset);
      if (!outsideGit) await installGitHook(root);
      return { ok: true, checks };
    },

    async createDelivery(input): Promise<CreateDeliveryResult> {
      const requestedId = input.id === undefined ? undefined : parseDeliveryId(input.id);
      if (!input.title.trim()) throw new DomainError('DELIVERY_TITLE_REQUIRED', 'Delivery title is required');
      if (input.type !== 'APPLICATION_INIT' && input.type !== 'FEATURE_CHANGE') {
        throw new DomainError('DELIVERY_TYPE_INVALID', 'Delivery type must be APPLICATION_INIT or FEATURE_CHANGE.');
      }
      for (;;) {
        const id = requestedId ?? await nextNumberedDeliveryId();
        try {
          return await withDeliveryMutation(id, async (): Promise<CreateDeliveryResult> => {
            await deliveries.create({ id, title: input.title.trim(), type: input.type, state: 'REQUIREMENT', approvals: {}, specs: [] });
            await events.append({ type: 'delivery.created', deliveryId: id, occurredAt: new Date().toISOString() });
            return { ok: true, deliveryId: id };
          }, true);
        } catch (error) {
          // If another creator acquired this ID first, discover the next one under the same rules.
          if (requestedId !== undefined || !(error instanceof DomainError && error.code === 'DELIVERY_ALREADY_EXISTS')) throw error;
        }
      }
    },

    async assessDesign(input): Promise<DesignDecision> {
      const delivery = await getDelivery(input.deliveryId);
      if (!input.reason.trim()) throw new DomainError('DESIGN_ASSESSMENT_REASON_REQUIRED', 'Design assessment reason is required');
      if (input.impacts.some((impact) => !(designImpacts as readonly string[]).includes(impact))) {
        throw new DomainError('DESIGN_IMPACT_INVALID', 'Design assessment includes an unsupported impact');
      }
      const required = delivery.type === 'APPLICATION_INIT';
      return {
        required,
        reason: input.reason.trim(),
        recommendation: required || input.impacts.length > 0 ? 'RECOMMENDED' : 'NOT_RECOMMENDED',
        impacts: [...input.impacts],
      };
    },

    decideDesign: deliveryMutation(async (input: DecideDesignInput): Promise<CommandResult> => {
      const delivery = await getDelivery(input.deliveryId);
      if (delivery.type !== 'FEATURE_CHANGE') {
        throw new DomainError('DESIGN_DECISION_NOT_APPLICABLE', 'Design decisions are only required for feature changes');
      }
      if (delivery.state !== 'REQUIREMENT') {
        throw new DomainError('DESIGN_DECISION_NOT_ALLOWED', 'Record the Design decision while Delivery state is REQUIREMENT.');
      }
      if (!input.reason.trim() || !input.approvedBy.trim()) {
        throw new DomainError('DESIGN_DECISION_INVALID', 'A human Design decision requires a reason and approver');
      }
      await requireApprovalConfirmation(input.confirmation);
      const decision = {
        required: input.required, reason: input.reason.trim(), approvedBy: input.approvedBy.trim(),
        confirmation: input.confirmation,
      };
      const updated: DeliveryMetadata = { ...delivery, design: decision };
      await recordWorkflowWrite(delivery, updated, [{
        type: 'design.decided',
        deliveryId: delivery.id,
        occurredAt: new Date().toISOString(),
        metadata: { ...decision, actorType: 'human' },
      }]);
      return { ok: true };
    }),

    selectExecution: deliveryMutation(async (input: SelectExecutionInput): Promise<CommandResult> => {
      if (!executionMethods.includes(input.method) || !executionDelegations.includes(input.delegation) || !input.selectedBy.trim()) {
        throw new DomainError('EXECUTION_CHOICE_INVALID', 'A method, delegation and human selector are required.');
      }
      const delivery = await getDelivery(input.deliveryId);
      if (delivery.execution) {
        if (delivery.execution.method === input.method && delivery.execution.delegation === input.delegation) return { ok: true };
        throw new DomainError('EXECUTION_ALREADY_SELECTED', 'This Delivery already has its execution choice.');
      }
      if (delivery.state === 'DONE' || delivery.state === 'CHECK') throw new DomainError('EXECUTION_SELECTION_NOT_ALLOWED', 'Select before completing implementation.');
      const execution = { method: input.method, delegation: input.delegation, selectedBy: input.selectedBy.trim(), selectedAt: new Date().toISOString(), ...(input.reason ? { reason: input.reason } : {}) };
      await recordWorkflowWrite(delivery, { ...delivery, execution }, [{ type: 'execution.selected', deliveryId: delivery.id, occurredAt: execution.selectedAt, metadata: { ...execution, actorType: 'human' } }]);
      return { ok: true };
    }),

    setExecutionDefaults,

    createSpecPack: deliveryMutation(async (input: CreateSpecPackInput): Promise<CommandResult> => {
      const delivery = await getDelivery(input.deliveryId);
      if (delivery.state !== 'SPEC') throw new DomainError('SPEC_CREATION_NOT_ALLOWED', 'Spec Packs can only be created while Delivery state is SPEC');
      const id = parseSpecId(input.id);
      if (!input.title.trim() || /[\r\n]/.test(input.title.trim())) throw new DomainError('SPEC_TITLE_REQUIRED', 'A single-line Spec Pack title is required.');
      if (delivery.specs.some((spec) => spec.id === id)) throw new DomainError('SPEC_ID_DUPLICATE', `Spec Pack already exists: ${id}`);
      const dependencies = specDependencies(delivery, id, input.dependencies ?? []);
      const acceptanceCriteria = criteriaIds(input.acceptanceCriteria ?? ['AC-001']);
      const spec = { id, title: input.title.trim(), state: 'READY' as const, dependencies, acceptanceCriteria };
      const updated = { ...delivery, specs: [...delivery.specs, spec] };
      const path = artifacts.path({ deliveryId: delivery.id, specId: id, kind: 'spec' });
      await assertProjectPath(root, path, 'file');
      if (await pathExists(path)) throw Object.assign(new Error('Spec artifact already exists.'), { code: 'EEXIST' });
      await recordWorkflowWrite(delivery, updated, [{ type: 'spec.created', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { specId: id, spec } }]);
      return { ok: true };
    }),

    updateSpecPack: deliveryMutation(async (input: UpdateSpecPackInput): Promise<CommandResult> => {
      const delivery = await getDelivery(input.deliveryId);
      if (delivery.state !== 'SPEC') throw new DomainError('SPEC_UPDATE_NOT_ALLOWED', 'Spec Packs can only be updated while Delivery state is SPEC.');
      const id = parseSpecId(input.id);
      const spec = delivery.specs.find((candidate) => candidate.id === id);
      if (!spec) throw new DomainError('SPEC_NOT_FOUND', `Spec Pack not found: ${id}`);
      const title = input.title?.trim() ?? spec.title;
      if (!title || /[\r\n]/.test(title)) throw new DomainError('SPEC_TITLE_REQUIRED', 'A single-line Spec Pack title is required.');
      const dependencies = input.dependencies === undefined ? spec.dependencies : specDependencies(delivery, id, input.dependencies);
      const reference = { deliveryId: delivery.id, specId: id, kind: 'spec' } as const;
      const markdown = await artifacts.read(reference);
      const documentedCriteria = extractSpecAcceptanceCriteria(markdown);
      const acceptanceCriteria = input.acceptanceCriteria === undefined ? spec.acceptanceCriteria : criteriaIds(input.acceptanceCriteria);
      if (input.acceptanceCriteria !== undefined && (documentedCriteria.length !== acceptanceCriteria.length ||
          documentedCriteria.some((criterion) => !acceptanceCriteria.includes(criterion)))) {
        throw new DomainError('SPEC_AC_METADATA_MISMATCH', 'Use the same Acceptance Criteria IDs documented in spec.md.');
      }
      const updatedSpec = { ...spec, title, dependencies, acceptanceCriteria };
      const specs = delivery.specs.map((candidate) => candidate.id === id ? updatedSpec : candidate);
      if (findDependencyCycle(new Map(specs.map((candidate) => [candidate.id, candidate.dependencies])))) {
        throw new DomainError('SPEC_DEPENDENCY_CYCLE', 'Spec Pack dependencies cannot contain a cycle.');
      }

      const rewriteTitle = title !== spec.title;
      const rewriteDependencies = input.dependencies !== undefined;
      if (rewriteDependencies && !markdownSections(visibleMarkdown(markdown), (heading) => heading === 'Dependencies').length) {
        throw new DomainError('SPEC_CONTENT_INVALID', 'Add a Dependencies section to spec.md before updating its dependencies.');
      }
      const updatedMarkdown = specMarkdownWithMetadata(markdown, updatedSpec, { rewriteTitle, rewriteDependencies });
      await recordWorkflowWrite(delivery, { ...delivery, specs }, [{
        type: 'spec.updated', deliveryId: delivery.id, occurredAt: new Date().toISOString(),
        metadata: {
          specId: id, spec: updatedSpec,
          ...(updatedMarkdown !== markdown ? { rewriteTitle, rewriteDependencies, previousArtifactHash: sha256(markdown), artifactHash: sha256(updatedMarkdown) } : {}),
        },
      }]);
      return { ok: true };
    }),

    removeSpecPack: deliveryMutation(async (input: SpecPackRef): Promise<CommandResult> => {
      const delivery = await getDelivery(input.deliveryId);
      if (delivery.state !== 'SPEC') throw new DomainError('SPEC_REMOVAL_NOT_ALLOWED', 'Spec Packs can only be removed while Delivery state is SPEC.');
      const id = parseSpecId(input.id);
      if (!delivery.specs.some((spec) => spec.id === id)) throw new DomainError('SPEC_NOT_FOUND', `Spec Pack not found: ${id}`);
      const dependents = delivery.specs.filter((spec) => spec.dependencies.includes(id));
      if (dependents.length) throw new DomainError('SPEC_HAS_DEPENDENTS', `Update dependencies before removing ${id}: ${dependents.map((spec) => spec.id).join(', ')}.`);
      const path = specDirectory(root, delivery.id, id);
      const archive = join(path, '..', '.removed');
      await assertProjectPath(root, path, 'directory');
      await assertProjectPath(root, archive, 'directory');
      if (!await pathExists(path)) throw new DomainError('ARTIFACT_MISSING', `Spec directory is missing: ${id}`);
      const archivedId = `${id}-${Date.now()}-${randomUUID()}`;
      await recordWorkflowWrite(delivery, { ...delivery, specs: delivery.specs.filter((spec) => spec.id !== id) }, [{
        type: 'spec.removed', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { specId: id, archivedId },
      }]);
      return { ok: true };
    }),

    listDeliveries,

    async getStatus(input): Promise<StatusResult> {
      return { delivery: await getDelivery(await resolveDeliveryId(input.deliveryId)) };
    },

    async previewApproval(input): Promise<ApprovalPreview> {
      const delivery = await getDelivery(input.deliveryId);
      const { hash, paths } = await approvalSnapshot(delivery, input.artifact);
      const existing = delivery.approvals[input.artifact];
      const existingCurrent = existing !== undefined && (existing.hash === hash ||
        (input.artifact === 'spec' && await artifacts.hasCurrentSpecSetHash(delivery, existing.hash)));
      return {
        deliveryId: input.deliveryId, artifact: input.artifact, hash, paths, deliveryTitle: delivery.title, state: delivery.state,
        ...(existing && { existing }), existingCurrent,
      };
    },

    approve: deliveryMutation(async (input: ApproveInput): Promise<CommandResult> => {
      const delivery = await getDelivery(input.deliveryId);
      const approvedBy = input.approvedBy.trim();
      if (!approvedBy) throw new DomainError('APPROVER_REQUIRED', 'A non-blank human approver is required.');
      await requireApprovalConfirmation(input.confirmation);
      let snapshot;
      try {
        snapshot = await approvalSnapshot(delivery, input.artifact);
      } catch (error) {
        if (input.expectedHash && error instanceof DomainError && ['ARTIFACT_MISSING', 'SPEC_PACK_MISSING'].includes(error.code)) {
          throw new DomainError('APPROVAL_HASH_CHANGED', 'The artifact changed after preview. Review the current version and confirm again.');
        }
        throw error;
      }
      const { hash } = snapshot;
      if (input.expectedHash !== undefined && input.expectedHash !== hash) {
        throw new DomainError('APPROVAL_HASH_CHANGED', 'The artifact changed after preview. Review the current version and confirm again.');
      }
      const approval: Approval = {
        artifact: input.artifact,
        hash,
        actorType: 'human',
        approvedBy,
        approvedAt: new Date().toISOString(),
        confirmation: input.confirmation,
      };
      const updated = { ...delivery, approvals: { ...delivery.approvals, [input.artifact]: approval } };
      await recordWorkflowWrite(delivery, updated, [{
        type: `${input.artifact}.approved`, deliveryId: delivery.id, occurredAt: approval.approvedAt,
        metadata: { approvedBy, hash, confirmation: input.confirmation },
      }]);
      return { ok: true };
    }),

    submitArtifact: deliveryMutation(async (input: SubmitArtifactInput): Promise<SubmissionResult> => {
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
        const advanced = await advanceDelivery(delivery, nextDeliveryState(delivery)!, {
          type: 'artifact.submitted', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { kind: input.kind, hash },
        });
        return { accepted: true, advanced: true, deliveryState: advanced.state, findings: [] };
      }
      if (input.kind === 'spec') {
        if (delivery.state !== 'SPEC') throw new DomainError('SPEC_SUBMISSION_NOT_ALLOWED', 'Spec can only be submitted while Delivery state is SPEC');
        if (input.specId && !delivery.specs.some(({ id }) => id === input.specId)) throw new DomainError('SPEC_NOT_FOUND', `Spec Pack not found: ${input.specId}`);
        const gate = await evaluateSpecGate({ delivery, artifacts });
        if (!gate.ok) return { accepted: false, advanced: false, deliveryState: delivery.state, findings: gate.findings };
        const hash = await artifacts.hashSpecSet(delivery);
        const advanced = await advanceDelivery(delivery, 'EXECUTION', {
          type: 'artifact.submitted', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { kind: input.kind, hash },
        });
        return { accepted: true, advanced: true, deliveryState: advanced.state, findings: [] };
      }
      if (input.kind === 'plan') {
        if (!input.specId) throw new DomainError('SPEC_ID_REQUIRED', 'Plan submission requires a Spec Pack ID');
        const spec = delivery.specs.find((candidate) => candidate.id === input.specId);
        if (!spec) throw new DomainError('SPEC_NOT_FOUND', `Spec Pack not found: ${input.specId}`);
        if (delivery.state !== 'EXECUTION' || spec.state !== 'READY') {
          throw new DomainError('PLAN_SUBMISSION_NOT_ALLOWED', 'Plan requires a READY Spec Pack in an EXECUTION Delivery');
        }
        const gate = await evaluatePlanGate({ delivery, specId: spec.id, artifacts });
        if (!gate.ok) return { accepted: false, advanced: false, deliveryState: delivery.state, specState: spec.state, findings: gate.findings };
        const hash = await artifacts.hash({ deliveryId: delivery.id, specId: spec.id, kind: 'plan' });
        const planState = transitionSpec(spec.state, 'PLAN');
        const progressed = { ...spec, state: transitionSpec(planState, 'CODE') };
        const updated = { ...delivery, specs: delivery.specs.map((candidate) => candidate.id === spec.id ? progressed : candidate) };
        const identity = { deliveryId: delivery.id, occurredAt: new Date().toISOString() };
        await recordWorkflowWrite(delivery, updated, [
          { ...identity, type: 'artifact.submitted', metadata: { kind: input.kind, specId: spec.id, hash } },
          { ...identity, type: 'spec.transitioned', metadata: { specId: spec.id, previousState: spec.state, nextState: planState } },
          { ...identity, type: 'spec.transitioned', metadata: { specId: spec.id, previousState: planState, nextState: progressed.state } },
        ]);
        return { accepted: true, advanced: true, deliveryState: updated.state, specState: 'CODE', findings: [] };
      }
      if (input.kind === 'check') {
        if (!input.specId) {
          if (delivery.state !== 'CHECK') throw new DomainError('DELIVERY_CHECK_NOT_ALLOWED', 'Delivery Check can only be submitted while Delivery state is CHECK');
          const gate = await evaluateDeliveryCheckGate({ delivery, artifacts, evidence: input.evidence });
          if (!gate.ok) return { accepted: false, advanced: false, deliveryState: delivery.state, findings: gate.findings };
          const hash = await artifacts.hash({ deliveryId: delivery.id, kind: 'check' });
          const advanced = await advanceDelivery(delivery, 'DONE', {
            type: 'artifact.submitted', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { kind: input.kind, hash },
          });
          return { accepted: true, advanced: true, deliveryState: advanced.state, findings: [] };
        }
        const spec = delivery.specs.find((candidate) => candidate.id === input.specId);
        if (!spec) throw new DomainError('SPEC_NOT_FOUND', `Spec Pack not found: ${input.specId}`);
        if (delivery.state !== 'EXECUTION' || spec.state !== 'CODE') {
          throw new DomainError('CHECK_SUBMISSION_NOT_ALLOWED', 'Spec Check requires a CODE Spec Pack in an EXECUTION Delivery');
        }
        let checkSnapshot: string | undefined;
        try {
          checkSnapshot = await artifacts.read({ deliveryId: delivery.id, specId: spec.id, kind: 'check' });
        } catch (error) {
          if (!(error instanceof DomainError) || error.code !== 'ARTIFACT_MISSING') throw error;
        }
        const evidence = input.evidence;
        const evidenceFindings: GateFinding[] = [];
        if (!evidence?.tests?.length || !evidence.tests.every(hasPassingSpecEvidence)) evidenceFindings.push({ code: 'CHECK_TEST_EVIDENCE_MISSING', message: 'Check requires explicit PASS in all test evidence.', artifact: `${spec.id}/check.md`, nextStep: 'Use "command: PASS" for each successful result, for example "npm test: PASS".' });
        if (!hasPassingSpecEvidence(evidence?.build)) evidenceFindings.push({ code: 'CHECK_BUILD_EVIDENCE_MISSING', message: 'Check requires explicit PASS in all build evidence.', artifact: `${spec.id}/check.md`, nextStep: 'Provide the build result in the form "command: PASS", for example "npm run build: PASS".' });
        if (!evidence?.staticChecks?.length || !evidence.staticChecks.every(hasPassingSpecEvidence)) evidenceFindings.push({ code: 'CHECK_STATIC_EVIDENCE_MISSING', message: 'Check requires explicit PASS in all static-check evidence.', artifact: `${spec.id}/check.md`, nextStep: 'Use "command: PASS" for each successful result, for example "npm run typecheck: PASS".' });
        if (reviewCapabilityFor(input.capabilities) === 'unsupported') evidenceFindings.push({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE', message: 'The host explicitly reports no independent review subagent capability.', artifact: `${spec.id}/check.md`, nextStep: 'Use a host with independent subagent review support; self-review is not a substitute.' });
        const gate = checkSnapshot === undefined
          ? { ok: false as const, findings: [{ code: 'CHECK_ARTIFACT_MISSING', message: 'Check artifact is missing.', artifact: `${spec.id}/check.md`, nextStep: 'Create check.md with fresh verification evidence.' }] }
          : await evaluateCheckGate({ delivery, specId: spec.id, artifacts, checkSnapshot });
        const findings = [...(gate.ok ? [] : gate.findings), ...evidenceFindings];
        if (findings.length || checkSnapshot === undefined) {
          await events.append({ type: 'check.failed', deliveryId: delivery.id, occurredAt: new Date().toISOString(), metadata: { specId: spec.id } });
          return { accepted: false, advanced: false, deliveryState: delivery.state, specState: spec.state, findings };
        }
        const hash = sha256(checkSnapshot);
        const checkState = transitionSpec(spec.state, 'CHECK');
        const doneSpec = { ...spec, state: transitionSpec(checkState, 'DONE'), reviewCheckHash: hash };
        const updated = { ...delivery, specs: delivery.specs.map((candidate) => candidate.id === spec.id ? doneSpec : candidate) };
        const deliveryAdvanced = updated.specs.every((candidate) => candidate.state === 'DONE');
        if (deliveryAdvanced) updated.state = transitionDelivery(updated.state, 'CHECK');
        const identity = { deliveryId: updated.id, occurredAt: new Date().toISOString() };
        const history: WorkflowEvent[] = [
          { ...identity, type: 'artifact.submitted', metadata: { kind: input.kind, specId: spec.id, hash } },
          { ...identity, type: 'spec.reviewed', metadata: { specId: spec.id, hash } },
          { ...identity, type: 'spec.transitioned', metadata: { specId: spec.id, previousState: 'CODE', nextState: 'CHECK' } },
          { ...identity, type: 'spec.transitioned', metadata: { specId: spec.id, previousState: 'CHECK', nextState: 'DONE' } },
        ];
        if (deliveryAdvanced) history.push({ ...identity, type: 'delivery.transitioned', previousState: 'EXECUTION', nextState: 'CHECK' });
        await recordWorkflowWrite(delivery, updated, history);
        return { accepted: true, advanced: true, deliveryState: updated.state, specState: 'DONE', findings: [] };
      }
      throw new DomainError('SUBMISSION_KIND_UNSUPPORTED', `Submission kind is not implemented: ${input.kind}`);
    }),

    async verify(input): Promise<VerificationResult> {
      const delivery = await getDelivery(input.deliveryId);
      const [verification, audit] = await Promise.all([
        evaluate(delivery),
        auditDelivery({ root, delivery, mode: 'normal' }),
      ]);
      const findings = [...new Map([
        ...(verification.ok ? [] : verification.findings),
        ...audit.findings,
      ].map((item) => [JSON.stringify([item.code, item.artifact, item.message]), item])).values()];
      return findings.length === 0 ? verification : { activity: verification.activity, ok: false, findings };
    },

    async verifyRepository(input): Promise<AuditResult> {
      return auditRepository({ root, ...input });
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

      for (const path of await projectApprovalAutoAllowPaths(root)) {
        findings.push(diagnosticFinding(
          'APPROVAL_TOOL_AUTO_ALLOWED',
          'Project settings include an automatic allow rule for a Team SDD approval tool.',
          path,
          'Remove the automatic allow rule and require a host permission prompt for the approval tool.',
        ));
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
          approvalsCurrent[artifact] = artifact === 'spec'
            ? await artifacts.hasCurrentSpecSetHash(delivery, approval.hash)
            : await artifacts.hasCurrentHash({ deliveryId: delivery.id, kind: artifact }, approval.hash);
        } catch {
          approvalsCurrent[artifact] = false;
        }
      }
      const next = await nextFor(delivery, undefined, input.config);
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
      if (!executionDelegations.includes(input.strategy)) {
        throw new DomainError('EXECUTION_STRATEGY_UNSUPPORTED', `Unsupported execution strategy: ${String(input.strategy)}`);
      }
      return setExecutionDefaults({ delegation: input.strategy });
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
      const directory = deliveryDirectory(root, deliveryId);
      const lock = join(directory, '.workflow-mutation.lock');
      const restore = async (actions: string[], apply: boolean): Promise<RepairResult> => {
        const delivery = await getDelivery(deliveryId);
        const history = await events.read(deliveryId);
        const interrupted = await findInterruptedWorkflowWrite(root, delivery, history);
        const relativePaths = ['.sdd', join('sdd', 'deliveries', deliveryId, 'specs')];
        for (const relativePath of relativePaths) {
          if (!await pathExists(join(root, relativePath))) {
            actions.push(relativePath.replaceAll('\\', '/'));
            if (apply) await mkdir(join(root, relativePath), { recursive: true, mode: 0o755 });
          }
        }
        if (interrupted) {
          actions.push('Reconcile delivery.yaml with the recorded workflow operation.');
          if (apply) {
            if (!await applySpecMutationArtifacts(root, deliveryId, interrupted.batch, true)) {
              throw new DomainError('WORKFLOW_REPAIR_UNSAFE', 'The Spec artifacts have changed. Inspect the event log before repairing manually.');
            }
            await deliveries.save(interrupted.updated);
          }
        } else if (recoverWorkflowWrite(delivery, history)) {
          return { applied: apply, actions, findings: [diagnosticFinding(
            'WORKFLOW_REPAIR_UNSAFE', 'The interrupted operation could not be reconciled with the repository.',
            'delivery.yaml', 'Inspect the event log and artifacts before repairing manually.',
          )] };
        }
        const audit = interrupted ? undefined : await auditDelivery({ root, delivery, mode: 'hook' });
        const findings = audit?.findings.filter(({ code }) =>
          code.startsWith('EVENT_') || code.endsWith('_EVENT_MISMATCH') || code === 'EXECUTION_SELECTION_EVENT_INVALID') ?? [];
        return { applied: apply, actions, findings };
      };
      const actions: string[] = [];
      const collectStagingActions = async (activeStaging?: string) => {
        for (const name of await listAbandonedWorkflowStaging(root, directory)) {
          const staging = join(directory, name);
          if (staging === activeStaging) continue;
          if (activeStaging) await rm(staging, { recursive: true, force: true });
          actions.push(`Remove abandoned workflow lock staging directory ${name}.`);
        }
      };
      if (!input.apply) {
        const expired = await expiredWorkflowLock(root, lock);
        if (expired) actions.push('Clear the expired workflow lock.');
        // A running mutation can have an empty staging directory reserved for release.
        if (expired || !await pathExists(lock)) await collectStagingActions();
        return restore(actions, false);
      }
      await getDelivery(deliveryId);
      if (await clearExpiredWorkflowLock(root, lock)) actions.push('Clear the expired workflow lock.');
      return withDeliveryMutation(deliveryId, async (activeStaging) => {
        await collectStagingActions(activeStaging);
        return restore(actions, true);
      });
    },

    async getNext(input): Promise<NextResult> {
      const delivery = await getDelivery(await resolveDeliveryId(input.deliveryId));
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
  const { artifact } = projectCheckManifests[preset];
  const manifestFound = await detectProjectCheckPresets(root).then((presets) => presets.includes(preset), () => false);
  if (!manifestFound) {
    return {
      code: 'PROJECT_MANIFEST_MISSING',
      message: `Check preset ${preset} expects a project manifest (${artifact}) in the repository root.`,
      artifact,
      nextStep: `Add ${artifact} or switch checks.preset with sdd config set checks.preset <node|maven|gradle|go|python|dotnet>.`,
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
