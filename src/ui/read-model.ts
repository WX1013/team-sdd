import { lstat, open, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, join, posix } from 'node:path';
import {
  ArtifactStore,
  deliveryCheckPath,
  deliveryDirectory,
  designPath,
  requirementPath,
  specDirectory,
} from '../artifacts/artifact-store.js';
import { defaultProjectConfig, detectCheckPreset, type ProjectConfig } from '../config/project-config.js';
import { DomainError } from '../domain/errors.js';
import {
  parseDeliveryId,
  type Approval,
  type ApprovalConfirmation,
  type DeliveryId,
  type DeliveryMetadata,
  type DeliveryState,
  type DeliveryType,
  type SpecState,
  type SpecSummary,
  type WorkflowEvent,
} from '../domain/types.js';
import { coverageFindingIds, requirementIds } from '../gates/coverage.js';
import { evaluateDesignGate, evaluateRequirementGate } from '../gates/requirements.js';
import {
  evaluateCheckGate,
  extractSpecAcceptanceCriteria,
} from '../gates/specs.js';
import type { GateFinding, GateResult } from '../gates/types.js';
import { markdownSections, visibleMarkdown } from '../markdown/structure.js';
import type { Activity } from '../runtime/next-context.js';
import { assertProjectPath } from '../storage/project-paths.js';
import { createSddService, type InvalidDeliveryItem } from '../workflow/service.js';
import { uiErrorMessage } from './errors.js';

export type UiSimpleStatusKey = 'not_started' | 'in_progress' | 'done';
export type UiNodeStatus = 'done' | 'active' | 'blocked' | 'stale' | 'pending' | 'skipped';
export type UiCheckItemState = 'pass' | 'fail' | 'pending';

export type UiApprovalView = {
  valid: boolean;
  by: string;
  hash: string;
  at: string;
  confirmation: ApprovalConfirmation | null;
};

export type UiBlockerView = {
  code: string;
  message: string;
  artifact: string;
  nextStep: string;
};

export type UiPlanTaskView = {
  name: string;
  state: 'done' | 'active' | 'pending';
};

export type UiSpecView = {
  id: string;
  title: string;
  state: SpecState;
  reqs: string[];
  acs: string[];
  deps: string[];
  specPath: string;
  specExists: boolean;
  specSummary: string;
  specUpdatedAt: string;
  plan: {
    path: string;
    exists: boolean;
    status: UiNodeStatus;
    statusText: string;
    tasks: UiPlanTaskView[];
    tracksProgress: boolean;
    changedFiles: number;
    updatedAt: string;
  };
  check: {
    path: string;
    exists: boolean;
    status: UiNodeStatus;
    statusText: string;
    tests: UiCheckItemState;
    build: UiCheckItemState;
    staticCheck: UiCheckItemState;
    review: UiCheckItemState;
    reviewer: string;
    blockingIssues: number;
    acSummary: string;
    blockers: UiBlockerView[];
    updatedAt: string;
  };
};

export type UiMarkdownFileEntry = {
  group: string;
  name: string;
  code: string;
  title: string;
  path: string;
  exists: boolean;
  status: UiNodeStatus;
  statusText: string;
  approval: UiApprovalView | null;
  updatedAt: string;
};

export type UiEventView = {
  type: string;
  actor: string;
  time: string;
  detail: string;
  tone: 'success' | 'primary' | 'warning' | 'muted';
};

export type UiDeliveryView = {
  id: string;
  title: string;
  type: DeliveryType;
  state: DeliveryState;
  activity: Activity;
  updating: boolean;
  simpleStatus: { key: UiSimpleStatusKey; label: string; status: UiNodeStatus };
  updatedAt: string;
  updatedBy: string;
  requirement: {
    title: string;
    path: string;
    exists: boolean;
    status: UiNodeStatus;
    statusText: string;
    reqs: string[];
    approval: UiApprovalView | null;
    summary: string;
    updatedAt: string;
    updatedBy: string;
    blockers: UiBlockerView[];
  };
  designDecision: {
    required: boolean;
    by: string;
    reason: string;
    at: string;
    confirmation: ApprovalConfirmation | null;
  } | null;
  design: {
    title: string;
    path: string;
    exists: boolean;
    status: UiNodeStatus;
    statusText: string;
    sections: string;
    reqCoverage: string;
    approval: UiApprovalView | null;
    summary: string;
    updatedAt: string;
    updatedBy: string;
    blockers: UiBlockerView[];
  };
  specs: UiSpecView[];
  specApproval: UiApprovalView | null;
  deliveryCheck: {
    path: string;
    exists: boolean;
    status: UiNodeStatus;
    statusText: string;
    coverage: string;
    integration: UiCheckItemState;
    regression: UiCheckItemState;
    acceptance: UiCheckItemState;
    updatedAt: string;
    updatedBy: string;
    blockers: UiBlockerView[];
  };
  markdownFiles: UiMarkdownFileEntry[];
  events: UiEventView[];
};

export type UiWorkspaceSnapshot = {
  generatedAt: string;
  workspace: {
    name: string;
    rootPath: string;
    checksPreset: string;
  };
  deliveries: UiDeliveryView[];
  invalid: InvalidDeliveryItem[];
  updating: string[];
  configError?: { code: string; message: string };
};

const DESIGN_REQUIRED_SECTIONS = [
  'System Boundary', 'Overall Architecture', 'Module Design', 'Data Model', 'API',
  'Core Flow', 'Permissions', 'Error Handling', 'Performance', 'Security',
  'Observability', 'Deployment', 'Compatibility / Migration', 'Test Strategy', 'Technical Risks', 'Requirement Coverage',
] as const;

function snapshotTimestamp(isoOrDate?: string | Date): string {
  if (!isoOrDate) return '—';
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return String(isoOrDate).slice(0, 16);
  return date.toISOString();
}

function shortHash(hash: string): string {
  if (!hash.startsWith('sha256:')) return hash;
  return `sha256:${hash.slice(7, 15)}`;
}

async function safeReadFileMeta(root: string, absolutePath: string): Promise<{ exists: boolean; content: string; mtime?: Date; unsafe?: boolean }> {
  try {
    await assertProjectPath(root, absolutePath, 'file');
    const [content, info] = await Promise.all([readFile(absolutePath, 'utf8'), lstat(absolutePath)]);
    return { exists: true, content, mtime: info.mtime };
  } catch (error) {
    if (error instanceof DomainError && error.code === 'PROJECT_PATH_UNSAFE') {
      return { exists: false, content: '', unsafe: true };
    }
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { exists: false, content: '' };
  }
}

function extractFirstSummary(markdown: string, fallback: string): string {
  if (!markdown.trim()) return fallback;
  const visible = visibleMarkdown(markdown);
  const lines = visible
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith('```') && !/^[-*_]{3,}$/.test(line) && !/^\|/.test(line));
  const picked = lines.find((line) => !/^[-*+]\s*(?:\[[ xX]\]\s*)?$/.test(line));
  if (!picked) return fallback;
  const clean = picked.replace(/^[-*+>\d.)\s]+/, '').replace(/[`*_]/g, '').trim();
  return clean.length > 110 ? `${clean.slice(0, 108)}…` : clean || fallback;
}

function extractFirstHeading(markdown: string, fallback: string): string {
  const m = visibleMarkdown(markdown).match(/^#\s+(.+)$/m);
  return m?.[1]?.trim() || fallback;
}

function gateFindings(result: GateResult): readonly GateFinding[] {
  return result.ok ? [] : result.findings;
}

function toBlockerViews(findings?: readonly GateFinding[]): UiBlockerView[] {
  if (!findings?.length) return [];
  return findings.map((f) => ({
    code: f.code,
    message: f.message,
    artifact: f.artifact,
    nextStep: f.nextStep,
  }));
}

function extractPlanTasks(markdown: string, specState: SpecState): { tasks: UiPlanTaskView[]; changedFiles: number; hasCheckboxes: boolean } {
  if (!markdown.trim()) return { tasks: [], changedFiles: 0, hasCheckboxes: false };
  const visible = visibleMarkdown(markdown);
  const tasks: UiPlanTaskView[] = [];

  // 1. Prefer explicit checkbox items if present
  const sections = markdownSections(visible, (title) => /^Task\b/i.test(title), 3);
  const checkMatches = sections.flatMap(({ body }) => [...body.matchAll(/^[ \t]*[-*+]\s+\[([ xX])\]\s+(.+)$/gm)]);
  if (checkMatches.length > 0) {
    let seenOpen = false;
    for (const m of checkMatches) {
      const done = m[1]?.toLowerCase() === 'x';
      const name = m[2]!.trim();
      if (done) {
        tasks.push({ name, state: 'done' });
      } else if (!seenOpen && (specState === 'CODE' || specState === 'CHECK')) {
        seenOpen = true;
        tasks.push({ name, state: 'active' });
      } else {
        tasks.push({ name, state: 'pending' });
      }
    }
  } else {
    // 2. Fallback to ### Task ... headings from SDD plan template
    sections.forEach(({ title: name }, index) => {
      const state: UiPlanTaskView['state'] = specState === 'DONE' || specState === 'CHECK'
        ? 'done'
        : specState === 'CODE' && index === 0
          ? 'active'
          : 'pending';
      tasks.push({ name, state });
    });
  }

  // Count distinct file paths referenced in Files / Expected Impact / backticked source paths
  const fileRefs = new Set<string>();
  for (const m of visible.matchAll(/`([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})`/g)) {
    const candidate = m[1]!;
    if (candidate.includes('/') && !candidate.startsWith('http')) {
      fileRefs.add(candidate);
    }
  }
  return { tasks, changedFiles: fileRefs.size, hasCheckboxes: checkMatches.length > 0 };
}

function parseCheckStatus(markdown: string, patterns: readonly RegExp[]): UiCheckItemState {
  if (!markdown.trim()) return 'pending';
  const visible = visibleMarkdown(markdown);
  let hasPass = false;
  let hasFail = false;
  for (const line of visible.split('\n')) {
    for (const pat of patterns) {
      const m = line.match(pat);
      if (!m?.[1]) continue;
      if (m[1].toUpperCase() === 'PASS') hasPass = true;
      else hasFail = true;
    }
  }
  if (hasFail) return 'fail';
  if (hasPass) return 'pass';
  return 'pending';
}

function extractReviewerInfo(markdown: string): { reviewer: string; blockingIssues: number } {
  if (!markdown.trim()) return { reviewer: '尚未记录', blockingIssues: 0 };
  const visible = visibleMarkdown(markdown);
  const reviewerMatch = visible.match(/(?:Reviewer|审查人|审查者)[ \t]*[:：][ \t]*(.+)$/im);
  const reviewer = reviewerMatch?.[1]?.replace(/[`*]/g, '').trim() || '尚未记录';
  const blockingMatch = visible.match(/Blocking\s+Issues[ \t]*[:：][ \t]*(\d+|none|0)/im);
  const blockingRaw = blockingMatch?.[1]?.toLowerCase();
  const blockingIssues = blockingRaw && blockingRaw !== 'none' ? Number(blockingRaw) || 0 : 0;
  return { reviewer, blockingIssues };
}

function summarizeEvent(event: WorkflowEvent, titles: ReadonlyMap<string, string>): UiEventView {
  const meta = event.metadata ?? {};
  const actor = String(meta.approvedBy ?? meta.selectedBy ?? meta.actor ?? 'core-engine');
  let detail = '';
  let tone: UiEventView['tone'] = 'primary';
  const confirmation = typeof meta.confirmation === 'string' ? ` · ${meta.confirmation}` : '';
  const weakerConfirmation = meta.confirmation === 'host-permission' || meta.confirmation === 'cli-non-tty';

  switch (event.type) {
    case 'delivery.created':
      detail = `创建交付 ${event.deliveryId}`;
      tone = 'primary';
      break;
    case 'requirement.approved':
    case 'design.approved':
    case 'spec.approved': {
      const label = { 'requirement.approved': '需求', 'design.approved': '技术设计', 'spec.approved': '整组 Spec' }[event.type];
      detail = `批准 ${label} · ${shortHash(String(meta.hash ?? ''))}${confirmation}`;
      tone = weakerConfirmation ? 'warning' : 'success';
      break;
    }
    case 'design.decided':
      detail = meta.required ? `需要技术设计：${String(meta.reason ?? '')}` : `豁免技术设计：${String(meta.reason ?? '')}`;
      detail += confirmation;
      tone = weakerConfirmation ? 'warning' : 'primary';
      break;
    case 'execution.selected':
      detail = `选择执行方式：${String(meta.method ?? '')} (${String(meta.delegation ?? '')})`;
      tone = 'primary';
      break;
    case 'spec.created': {
      const id = String(meta.specId ?? '');
      const title = titles.get(id);
      detail = `拆分 Spec Pack ${id}${title ? ' · ' + title : ''}`;
      break;
    }
    case 'spec.updated':
      detail = `修改 Spec Pack ${String(meta.specId ?? '')}`;
      break;
    case 'spec.removed':
      detail = `移除 Spec Pack ${String(meta.specId ?? '')}`;
      break;
    case 'delivery.transitioned':
    case 'spec.transitioned': {
      const spec = event.type === 'spec.transitioned';
      const previous = spec ? meta.previousState : event.previousState;
      const next = spec ? meta.nextState : event.nextState;
      detail = `${spec ? String(meta.specId ?? '') + ' ' : ''}${String(previous ?? '')} → ${String(next ?? '')}`;
      tone = next === 'DONE' ? 'success' : 'primary';
      break;
    }
    case 'spec.reviewed':
      detail = `${String(meta.specId ?? '')} 独立审查通过 · ${shortHash(String(meta.hash ?? ''))}`;
      tone = 'success';
      break;
    case 'check.failed':
      detail = `${String(meta.specId ?? '')} 检查未通过`;
      tone = 'warning';
      break;
    case 'delivery.completed':
      detail = '交付已完成';
      tone = 'success';
      break;
    case 'artifact.submitted':
      detail = `提交 ${String(meta.kind ?? 'artifact')}${meta.specId ? ` (${String(meta.specId)})` : ''}`;
      tone = meta.accepted === false ? 'warning' : 'success';
      break;
    default:
      detail = event.previousState && event.nextState
        ? `${event.previousState} → ${event.nextState}`
        : event.type;
      tone = 'muted';
      break;
  }

  return {
    type: event.type,
    actor,
    time: snapshotTimestamp(event.occurredAt),
    detail,
    tone,
  };
}

function toApprovalView(approval: Approval | undefined, isCurrent: boolean): UiApprovalView | null {
  if (!approval) return null;
  return {
    valid: isCurrent,
    by: approval.approvedBy,
    hash: shortHash(approval.hash),
    at: snapshotTimestamp(approval.approvedAt),
    confirmation: approval.confirmation ?? null,
  };
}

function deriveSimpleStatus(
  delivery: DeliveryMetadata,
  reqApprovalCurrent: boolean,
): { key: UiSimpleStatusKey; label: string; status: UiNodeStatus } {
  if (delivery.state === 'DONE') {
    return { key: 'done', label: '已完成', status: 'done' };
  }
  if (
    delivery.state === 'REQUIREMENT' &&
    !reqApprovalCurrent &&
    !delivery.approvals.requirement &&
    delivery.specs.length === 0
  ) {
    return { key: 'not_started', label: '未开始', status: 'pending' };
  }
  return { key: 'in_progress', label: '进行中', status: 'active' };
}

function posixRelativeDeliveryPath(deliveryId: DeliveryId, ...segments: string[]): string {
  return posix.join('sdd', 'deliveries', deliveryId, ...segments);
}

async function mutationInProgress(root: string, id: string): Promise<boolean> {
  try {
    const lock = join(deliveryDirectory(root, parseDeliveryId(id)), '.workflow-mutation.lock');
    await assertProjectPath(root, lock, 'directory');
    return (await lstat(lock)).isDirectory();
  } catch {
    return false;
  }
}

async function buildDeliveryView(root: string, deliveryId: DeliveryId, config: ProjectConfig, updating: boolean): Promise<UiDeliveryView> {
  const service = createSddService({ root });
  const artifacts = new ArtifactStore(root);
  const [inspection, rawEvents] = await Promise.all([
    service.inspect({ deliveryId, config }),
    service.events({ deliveryId }),
  ]);
  const { delivery, activity, approvalsCurrent, next } = inspection;
  const activeGate: GateResult = next.blockers.length ? { ok: false, findings: next.blockers } : { ok: true };

  const specTitles = new Map(delivery.specs.map((spec) => [spec.id, spec.title]));
  // Stable sort preserves reverse log order for tied timestamps.
  const sortedEvents = [...rawEvents].reverse().sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  const eventViews = sortedEvents.map((event) => summarizeEvent(event, specTitles));
  const latestEvent = sortedEvents[0];
  const latestEventTime = eventViews[0]?.time;
  const latestEventActor = eventViews[0]?.actor ?? '—';

  // Read delivery-level markdown files
  const reqFile = await safeReadFileMeta(root, requirementPath(root, deliveryId));
  const designFile = await safeReadFileMeta(root, designPath(root, deliveryId));
  const delCheckFile = await safeReadFileMeta(root, deliveryCheckPath(root, deliveryId));
  const deliveryYamlFile = await safeReadFileMeta(root, join(deliveryDirectory(root, deliveryId), 'delivery.yaml'));

  const reqIds = requirementIds(reqFile.content);
  const reqGate = activity === 'REQUIREMENT' ? activeGate : await evaluateRequirementGate({ delivery, artifacts });
  const reqApproval = toApprovalView(delivery.approvals.requirement, approvalsCurrent.requirement);
  const reqPassed = reqGate.ok || delivery.state !== 'REQUIREMENT';
  const reqBlockers = delivery.state === 'REQUIREMENT' || !approvalsCurrent.requirement
    ? toBlockerViews(gateFindings(reqGate))
    : [];
  const reqStatus: UiNodeStatus = reqApproval && !reqApproval.valid
    ? 'stale'
    : reqPassed && reqBlockers.length === 0
      ? 'done'
      : reqFile.exists
        ? (reqBlockers.length > 0 ? 'blocked' : 'active')
        : 'pending';
  const reqStatusText = reqStatus === 'done'
    ? (reqApproval ? '已批准 · 有效' : '已通过')
    : reqStatus === 'stale'
      ? '审批失效'
      : reqStatus === 'blocked'
        ? '待需求审批'
        : reqFile.exists
          ? '草稿编写中'
          : '尚未创建';

  const designDecisionEvent = rawEvents.filter((ev) => ev.type === 'design.decided').at(-1);
  const designDecision = delivery.design
    ? {
        required: delivery.design.required,
        by: delivery.design.approvedBy ?? String(designDecisionEvent?.metadata?.approvedBy ?? '尚未记录'),
        confirmation: delivery.design.confirmation ?? null,
        reason: delivery.design.reason,
        at: snapshotTimestamp(designDecisionEvent?.occurredAt ?? deliveryYamlFile.mtime),
      }
    : null;

  // Design node view
  const designSkipped = delivery.type === 'FEATURE_CHANGE' && delivery.design?.required === false;
  const designGate = activity === 'DESIGN' ? activeGate : await evaluateDesignGate({ delivery, artifacts });
  const designApproval = toApprovalView(delivery.approvals.design, approvalsCurrent.design);
  const designVisible = visibleMarkdown(designFile.content);
  const presentDesignHeadings = new Set(markdownSections(designVisible, () => true).map((s) => s.title));
  const matchedDesignSectionCount = DESIGN_REQUIRED_SECTIONS.filter((s) => presentDesignHeadings.has(s)).length;
  const designCoverageBody = markdownSections(designVisible, (t) => t === 'Requirement Coverage').map((s) => s.body).join('\n');
  const missingDesignReqs = reqIds.length > 0 ? coverageFindingIds(reqIds, designCoverageBody) : [];
  const coveredDesignReqs = Math.max(0, reqIds.length - missingDesignReqs.length);

  const designBlockers = !designSkipped && (delivery.state === 'DESIGN' || (designApproval && !designApproval.valid))
    ? toBlockerViews(gateFindings(designGate))
    : [];

  let designStatus: UiNodeStatus;
  let designStatusText: string;
  if (designSkipped) {
    designStatus = 'skipped';
    designStatusText = '已跳过 · 合法豁免';
  } else if (delivery.state === 'REQUIREMENT') {
    designStatus = 'pending';
    designStatusText = '等待需求批准';
  } else if (designApproval && !designApproval.valid) {
    designStatus = 'stale';
    designStatusText = '审批失效，文件在审批后被修改';
  } else if (designGate.ok || (delivery.state !== 'DESIGN' && designFile.exists)) {
    designStatus = 'done';
    designStatusText = `已批准 · ${matchedDesignSectionCount}/${DESIGN_REQUIRED_SECTIONS.length} 章节`;
  } else if (designBlockers.length > 0) {
    designStatus = 'blocked';
    designStatusText = '待完善 / 待审批';
  } else {
    designStatus = designFile.exists ? 'active' : 'pending';
    designStatusText = designFile.exists ? '设计编写中' : '尚未创建';
  }

  // Spec Packs
  const specViews: UiSpecView[] = await Promise.all(
    delivery.specs.map(async (spec: SpecSummary) => {
      const spDir = specDirectory(root, deliveryId, spec.id);
      const specFile = await safeReadFileMeta(root, join(spDir, 'spec.md'));
      const planFile = await safeReadFileMeta(root, join(spDir, 'plan.md'));
      const checkFile = await safeReadFileMeta(root, join(spDir, 'check.md'));

      const specVisible = visibleMarkdown(specFile.content);
      const specReqSources = markdownSections(specVisible, (t) => t === 'Requirement Sources').map((s) => s.body).join('\n');
      const specReqs = requirementIds(specReqSources || specFile.content);
      const parsedAcs = extractSpecAcceptanceCriteria(specFile.content);
      const acs = parsedAcs.length > 0 ? parsedAcs : spec.acceptanceCriteria;

      const { tasks, changedFiles, hasCheckboxes } = extractPlanTasks(planFile.content, spec.state);
      const doneTasks = tasks.filter((t) => t.state === 'done').length;

      let planStatus: UiNodeStatus;
      let planStatusText: string;
      if (spec.state === 'DONE' || spec.state === 'CHECK') {
        planStatus = 'done';
        planStatusText = tasks.length ? `编码完成 · ${doneTasks}/${tasks.length}` : '计划完成';
      } else if (spec.state === 'CODE') {
        planStatus = 'active';
        planStatusText = tasks.length ? (hasCheckboxes ? `编码中 · ${doneTasks}/${tasks.length}` : `${tasks.length} 个任务，进行中`) : '编码进行中';
      } else if (spec.state === 'PLAN' || planFile.exists) {
        planStatus = 'active';
        planStatusText = tasks.length ? `计划中 · ${doneTasks}/${tasks.length}` : '计划编写中';
      } else {
        planStatus = 'pending';
        planStatusText = '待开始';
      }

      // Evaluate spec check gate only when relevant
      const checkGate: GateResult = activity === 'CHECK' && inspection.activeSpec?.id === spec.id
        ? activeGate
        : spec.state === 'CODE' || spec.state === 'CHECK' || (spec.state !== 'DONE' && checkFile.exists)
          ? await evaluateCheckGate({ delivery, artifacts, specId: spec.id })
          : { ok: true };

      const testsState = parseCheckStatus(checkFile.content, [/(?:^|\s)Tests?[ \t]*[:：|][ \t]*(PASS|FAIL(?:ED)?)/i]);
      const buildState = parseCheckStatus(checkFile.content, [/(?:^|\s)Build[ \t]*[:：|][ \t]*(PASS|FAIL(?:ED)?)/i]);
      const staticState = parseCheckStatus(checkFile.content, [/(?:^|\s)Static(?:\s+Checks?)?[ \t]*[:：|][ \t]*(PASS|FAIL(?:ED)?)/i]);
      const reviewExplicit = parseCheckStatus(checkFile.content, [/(?:^|\s)(?:Independent\s+Review|Review\s+Result|Verdict)[ \t]*[:：|][ \t]*(PASS|FAIL(?:ED)?)/i]);
      const { reviewer, blockingIssues } = extractReviewerInfo(checkFile.content);

      const checkGateFindings = gateFindings(checkGate);
      const hasReviewBlocker = checkGateFindings.some((f) => f.code.includes('REVIEW'));
      const reviewState: UiCheckItemState = spec.state === 'DONE'
        ? 'pass'
        : reviewExplicit !== 'pending'
          ? reviewExplicit
          : hasReviewBlocker
            ? 'fail'
            : 'pending';

      const checkBlockers = spec.state === 'DONE' ? [] : toBlockerViews(checkGateFindings);
      let checkStatus: UiNodeStatus;
      let checkStatusText: string;
      if (spec.state === 'DONE') {
        checkStatus = 'done';
        checkStatusText = '全部 PASS';
      } else if (checkBlockers.length > 0 && (spec.state === 'CHECK' || spec.state === 'CODE')) {
        checkStatus = 'blocked';
        checkStatusText = hasReviewBlocker ? '缺独立审查' : '检查待通过';
      } else if (checkFile.exists) {
        checkStatus = 'active';
        checkStatusText = '验证中';
      } else {
        checkStatus = 'pending';
        checkStatusText = '未开始';
      }

      const acSummary = acs.length
        ? `${acs.slice(0, 3).join(' · ')} ${spec.state === 'DONE' ? 'PASS' : '待确认'}`
        : spec.state === 'DONE' ? '验收通过' : '待验证';

      return {
        id: spec.id,
        title: spec.title,
        state: spec.state,
        reqs: specReqs,
        acs,
        deps: [...spec.dependencies],
        specPath: posixRelativeDeliveryPath(deliveryId, 'specs', spec.id, 'spec.md'),
        specExists: specFile.exists,
        specSummary: specFile.unsafe ? '路径不安全' : extractFirstSummary(specFile.content, `${spec.title} 规格说明`),
        specUpdatedAt: snapshotTimestamp(specFile.mtime ?? latestEvent?.occurredAt),
        plan: {
          path: posixRelativeDeliveryPath(deliveryId, 'specs', spec.id, 'plan.md'),
          exists: planFile.exists,
          status: planStatus,
          statusText: planFile.unsafe ? '路径不安全' : planStatusText,
          tasks,
          tracksProgress: hasCheckboxes || spec.state === 'CHECK' || spec.state === 'DONE',
          changedFiles,
          updatedAt: snapshotTimestamp(planFile.mtime ?? latestEvent?.occurredAt),
        },
        check: {
          path: posixRelativeDeliveryPath(deliveryId, 'specs', spec.id, 'check.md'),
          exists: checkFile.exists,
          status: checkStatus,
          statusText: checkFile.unsafe ? '路径不安全' : checkStatusText,
          tests: spec.state === 'DONE' && testsState === 'pending' ? 'pass' : testsState,
          build: spec.state === 'DONE' && buildState === 'pending' ? 'pass' : buildState,
          staticCheck: spec.state === 'DONE' && staticState === 'pending' ? 'pass' : staticState,
          review: reviewState,
          reviewer,
          blockingIssues,
          acSummary,
          blockers: checkBlockers,
          updatedAt: snapshotTimestamp(checkFile.mtime ?? latestEvent?.occurredAt),
        },
      };
    }),
  );

  // Delivery-level check
  const delCheckGate: GateResult = delivery.state === 'CHECK' ? activeGate : { ok: true };

  const integrationState = parseCheckStatus(delCheckFile.content, [/(?:Local\s+)?Integration(?:\s+Verification)?[ \t]*[:：|][ \t]*(PASS|FAIL(?:ED)?)/i]);
  const regressionState = parseCheckStatus(delCheckFile.content, [/Regression(?:\s+Verification)?[ \t]*[:：|][ \t]*(PASS|FAIL(?:ED)?)/i]);
  const acceptanceState = parseCheckStatus(delCheckFile.content, [/Delivery\s+(?:Level\s+)?Acceptance[ \t]*[:：|][ \t]*(PASS|FAIL(?:ED)?)/i]);

  const delCheckBlockers = delivery.state === 'DONE'
    ? []
    : delivery.state === 'CHECK'
      ? toBlockerViews(gateFindings(delCheckGate))
      : [];

  let delCheckStatus: UiNodeStatus;
  let delCheckStatusText: string;
  if (delivery.state === 'DONE') {
    delCheckStatus = 'done';
    delCheckStatusText = 'DONE · 100% 通过';
  } else if (delivery.state === 'CHECK') {
    delCheckStatus = delCheckBlockers.length > 0 ? 'blocked' : 'active';
    delCheckStatusText = delCheckBlockers.length > 0 ? '验收待通过' : '验收进行中';
  } else {
    delCheckStatus = 'pending';
    delCheckStatusText = '待验';
  }

  const coveredSpecsReqs = new Set(specViews.flatMap((s) => s.reqs));
  const coveragePct = reqIds.length === 0
    ? '未定义需求编号'
    : `${Math.round((reqIds.filter((r) => coveredSpecsReqs.has(r)).length / reqIds.length) * 100)}%`;

  // Collect all .md files for Delivery Document Preview
  const markdownFiles: UiMarkdownFileEntry[] = [
    {
      group: '交付级文档',
      name: 'requirement.md',
      code: 'REQUIREMENT',
      title: extractFirstHeading(reqFile.content, '需求基线'),
      path: posixRelativeDeliveryPath(deliveryId, 'requirement.md'),
      exists: reqFile.exists,
      status: reqStatus,
      statusText: reqFile.unsafe ? '路径不安全' : reqStatusText,
      approval: reqApproval,
      updatedAt: snapshotTimestamp(reqFile.mtime ?? delivery.approvals.requirement?.approvedAt),
    },
    {
      group: '交付级文档',
      name: 'design.md',
      code: 'DESIGN',
      title: designSkipped ? '技术设计（已跳过）' : extractFirstHeading(designFile.content, '技术设计'),
      path: posixRelativeDeliveryPath(deliveryId, 'design.md'),
      exists: designFile.exists,
      status: designStatus,
      statusText: designFile.unsafe ? '路径不安全' : designStatusText,
      approval: designApproval,
      updatedAt: snapshotTimestamp(designFile.mtime ?? delivery.approvals.design?.approvedAt),
    },
    {
      group: '交付级文档',
      name: 'check.md',
      code: 'DELIVERY CHECK',
      title: '整体交付验收报告',
      path: posixRelativeDeliveryPath(deliveryId, 'check.md'),
      exists: delCheckFile.exists,
      status: delCheckStatus,
      statusText: delCheckFile.unsafe ? '路径不安全' : delCheckStatusText,
      approval: null,
      updatedAt: snapshotTimestamp(delCheckFile.mtime),
    },
  ];

  const specApproval = toApprovalView(delivery.approvals.spec, approvalsCurrent.spec);
  for (const sp of specViews) {
    const groupLabel = `${sp.id} · ${sp.title}`;
    const spStatus: UiNodeStatus = sp.state === 'DONE' ? 'done' : sp.state === 'CODE' || sp.state === 'PLAN' || sp.state === 'CHECK' ? 'active' : 'pending';
    markdownFiles.push(
      {
        group: groupLabel,
        name: 'spec.md',
        code: `${sp.id} · SPEC`,
        title: sp.title,
        path: sp.specPath,
        exists: sp.specExists,
        status: spStatus,
        statusText: !sp.specExists && sp.specSummary === '路径不安全' ? sp.specSummary : sp.state,
        approval: null,
        updatedAt: sp.specUpdatedAt,
      },
      {
        group: groupLabel,
        name: 'plan.md',
        code: `${sp.id} · PLAN`,
        title: `${sp.id} 实施计划`,
        path: sp.plan.path,
        exists: sp.plan.exists,
        status: sp.plan.status,
        statusText: sp.plan.statusText,
        approval: null,
        updatedAt: sp.plan.updatedAt,
      },
      {
        group: groupLabel,
        name: 'check.md',
        code: `${sp.id} · CHECK`,
        title: `${sp.id} 检查报告`,
        path: sp.check.path,
        exists: sp.check.exists,
        status: sp.check.status,
        statusText: sp.check.statusText,
        approval: null,
        updatedAt: sp.check.updatedAt,
      },
    );
  }

  const latestMtime = [reqFile.mtime, designFile.mtime, delCheckFile.mtime, deliveryYamlFile.mtime]
    .filter((d): d is Date => Boolean(d))
    .sort((a, b) => b.getTime() - a.getTime())[0];
  const updatedAt = latestEventTime ?? snapshotTimestamp(latestMtime);
  const simpleStatus = deriveSimpleStatus(delivery, approvalsCurrent.requirement);

  return {
    id: delivery.id,
    title: delivery.title,
    type: delivery.type,
    state: delivery.state,
    activity,
    updating: updating || await mutationInProgress(root, deliveryId),
    simpleStatus,
    updatedAt,
    updatedBy: latestEventActor,
    requirement: {
      title: extractFirstHeading(reqFile.content, `${delivery.title} 需求基线`),
      path: posixRelativeDeliveryPath(deliveryId, 'requirement.md'),
      exists: reqFile.exists,
      status: reqStatus,
      statusText: reqFile.unsafe ? '路径不安全' : reqStatusText,
      reqs: reqIds,
      approval: reqApproval,
      summary: extractFirstSummary(reqFile.content, `共 ${reqIds.length} 项基线需求`),
      updatedAt: snapshotTimestamp(reqFile.mtime ?? delivery.approvals.requirement?.approvedAt ?? latestEvent?.occurredAt),
      updatedBy: delivery.approvals.requirement?.approvedBy ?? latestEventActor,
      blockers: reqBlockers,
    },
    designDecision,
    design: {
      title: designSkipped ? '技术设计（人工决定跳过）' : extractFirstHeading(designFile.content, '技术设计方案'),
      path: designSkipped
        ? posixRelativeDeliveryPath(deliveryId, 'delivery.yaml')
        : posixRelativeDeliveryPath(deliveryId, 'design.md'),
      exists: designFile.exists,
      status: designStatus,
      statusText: designFile.unsafe ? '路径不安全' : designStatusText,
      sections: designSkipped ? '跳过' : `${matchedDesignSectionCount} / ${DESIGN_REQUIRED_SECTIONS.length}`,
      reqCoverage: designSkipped ? '直达 Spec' : `${coveredDesignReqs} / ${reqIds.length}`,
      approval: designApproval,
      summary: designSkipped
        ? `已豁免技术设计：${designDecision?.reason ?? ''}`
        : extractFirstSummary(designFile.content, '技术架构与需求覆盖设计'),
      updatedAt: snapshotTimestamp(designFile.mtime ?? delivery.approvals.design?.approvedAt ?? designDecisionEvent?.occurredAt ?? latestEvent?.occurredAt),
      updatedBy: delivery.approvals.design?.approvedBy ?? designDecision?.by ?? latestEventActor,
      blockers: designBlockers,
    },
    specs: specViews,
    specApproval,
    deliveryCheck: {
      path: posixRelativeDeliveryPath(deliveryId, 'check.md'),
      exists: delCheckFile.exists,
      status: delCheckStatus,
      statusText: delCheckFile.unsafe ? '路径不安全' : delCheckStatusText,
      coverage: coveragePct,
      integration: delivery.state === 'DONE' && integrationState === 'pending' ? 'pass' : integrationState,
      regression: delivery.state === 'DONE' && regressionState === 'pending' ? 'pass' : regressionState,
      acceptance: delivery.state === 'DONE' && acceptanceState === 'pending' ? 'pass' : acceptanceState,
      updatedAt: snapshotTimestamp(delCheckFile.mtime ?? latestEvent?.occurredAt),
      updatedBy: latestEventActor,
      blockers: delCheckBlockers,
    },
    markdownFiles,
    events: eventViews,
  };
}

export async function buildWorkspaceSnapshot(root: string): Promise<UiWorkspaceSnapshot> {
  const service = createSddService({ root });
  const [listResult, configResult] = await Promise.all([
    service.listDeliveries(),
    service.getConfig().then((config) => ({ config, configError: undefined, configured: true })).catch(async () => {
      const missing = await lstat(join(root, '.sdd/config.yaml')).then(() => false, (failure: NodeJS.ErrnoException) => failure.code === 'ENOENT');
      const configError = missing ? undefined : {
        code: 'PROJECT_CONFIG_INVALID',
        message: uiErrorMessage('PROJECT_CONFIG_INVALID'),
      };
      return { config: defaultProjectConfig, configError, configured: false };
    }),
  ]);

  const deliveries: UiDeliveryView[] = [];
  const invalid: InvalidDeliveryItem[] = [];
  const updating: string[] = [];
  for (const item of listResult.invalid) {
    if (await mutationInProgress(root, item.id)) updating.push(item.id);
    else invalid.push({ ...item, message: uiErrorMessage(item.code) });
  }
  for (let offset = 0; offset < listResult.deliveries.length; offset += 4) {
    const batch = listResult.deliveries.slice(offset, offset + 4);
    const views = await Promise.all(batch.map(async ({ id }) => {
      const writing = await mutationInProgress(root, id);
      try {
        return { view: await buildDeliveryView(root, id, configResult.config, writing) };
      } catch (error) {
        if (writing || await mutationInProgress(root, id)) return { updating: id };
        const code = error instanceof DomainError ? error.code : 'DELIVERY_READ_ERROR';
        return { invalid: { id, path: posixRelativeDeliveryPath(id, 'delivery.yaml'), code, message: uiErrorMessage(code) } };
      }
    }));
    for (const view of views) {
      if (view.view) deliveries.push(view.view);
      else if (view.updating) updating.push(view.updating);
      else if (view.invalid) invalid.push(view.invalid);
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    workspace: {
      name: basename(root),
      rootPath: basename(root),
      checksPreset: configResult.configured ? detectCheckPreset(configResult.config.checks) ?? 'custom' : '未配置',
    },
    ...(configResult.configError ? { configError: configResult.configError } : {}),
    deliveries,
    invalid,
    updating: updating.sort(),
  };
}

export async function readDeliveryMarkdownFile(
  root: string,
  deliveryIdInput: string,
  relativePathInput: string,
): Promise<{ exists: boolean; path: string; content: string }> {
  const deliveryId = parseDeliveryId(deliveryIdInput);
  const path = relativePathInput.replace(/\\/g, '/');
  const normalized = posix.normalize(path);
  const expectedPrefix = `sdd/deliveries/${deliveryId}/`;

  const segments = path.split('/');
  if (!normalized.startsWith(expectedPrefix) || segments.includes('..') || !normalized.endsWith('.md') || normalized.includes('\0')) {
    throw new DomainError('PROJECT_PATH_UNSAFE', 'Markdown preview path must stay inside the Delivery directory.');
  }

  const relativeSegments = normalized.split('/');
  const absolutePath = join(root, ...relativeSegments);
  await assertProjectPath(root, absolutePath, 'file');

  try {
    const limit = 2 * 1024 * 1024;
    const tooLarge = () => new DomainError('ARTIFACT_TOO_LARGE', 'Markdown preview is limited to 2 MiB.');
    const file = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new DomainError('PROJECT_PATH_UNSAFE', 'Markdown preview requires a regular file.');
      if (info.size > limit) throw tooLarge();
      let buffer = Buffer.alloc(info.size + 1);
      let length = 0;
      for (;;) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
        if (length > limit) throw tooLarge();
        if (length === buffer.length) {
          const grown = Buffer.alloc(Math.min(limit + 1, Math.max(length * 2, 4096)));
          buffer.copy(grown);
          buffer = grown;
        }
      }
      return { exists: true, path: normalized, content: buffer.toString('utf8', 0, length) };
    } finally {
      await file.close();
    }
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { exists: false, path: normalized, content: '' };
    }
    throw error;
  }
}
