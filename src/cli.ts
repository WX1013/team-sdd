#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError, Option } from 'commander';
import { checkPresetNames, detectCheckPreset, type CheckPreset, type ProjectConfig, type ProjectExecutionStrategy } from './config/project-config.js';
import { DomainError } from './domain/errors.js';
import { confirmationStrength, type ApprovalConfirmation, type ApprovalArtifact, executionMethods, executionDelegations, type ExecutionMethod, type ExecutionDelegation, designImpacts, parseDeliveryId, type DeliveryMetadata } from './domain/types.js';
import { createAgentContextService } from './workflow/agent-context-service.js';
import { planProgress } from './runtime/plan-progress.js';
import { renderArtifactTemplate } from './skills/registry.js';
import { createSddService } from './workflow/service.js';
import { createProjectAgentInstaller, installCurrentPackage, parseAgentSelection, parseSkillSelection, registerCodexProjectMarketplace, type ProjectAgentInstaller } from './agents/index.js';
import { sha256 } from './artifacts/artifact-store.js';
import { gitUserName } from './integrations/git-identity.js';
import { evaluateAgentHookPayload, isGovernedStatePath } from './integrations/agent-guard.js';
import { packageManifest as currentPackageManifest } from './package-info.js';
import { openUrlInBrowser, startUiServer, type UiServerHandle } from './ui/index.js';

export type CliResult = { exitCode: number; stdout: string; stderr: string };
export type CliDependencies = {
  projectAgentInstaller?: ProjectAgentInstaller;
  installCurrentPackage?: typeof installCurrentPackage;
  registerCodexProjectMarketplace?: typeof registerCodexProjectMarketplace;
  packageManifest?: { name: string; version: string };
  openBrowser?: (url: string) => void;
  isInteractive?: boolean;
  prompt?: (message: string) => Promise<string>;
  waitForUiShutdown?: (handle: UiServerHandle) => Promise<void>;
};

const sharedSkillPath = '.agents/skills/team-sdd/SKILL.md';
const hostFirstRunChecks = {
  claude: 'Claude Code：运行 /sdd:doctor 检查命令是否可用。',
  codebuddy: 'CodeBuddy：运行 /sdd:doctor 检查命令是否可用。',
  codex: 'Codex：运行 /sdd-doctor 检查命令是否可用。',
  cursor: 'Cursor：在聊天中发送「请通过 Team SDD MCP 调用 sdd_doctor 检查当前项目」。',
};

function displayState(state: string): string {
  return state.charAt(0) + state.slice(1).toLowerCase().replaceAll('_', ' ');
}

function displayFindings(
  blockedProgression: string,
  findings: ReadonlyArray<{ code: string; message: string; nextStep: string }>,
): string {
  const issueLabel = findings.length === 1 ? 'issue needs' : 'issues need';
  const repairs = findings
    .map((finding, index) => `${index + 1}. [${finding.code}] ${finding.message}\n   → ${finding.nextStep}`)
    .join('\n\n');
  return `${blockedProgression}\n\n${findings.length} ${issueLabel} attention:\n\n${repairs}`;
}

function displayWorkflow(delivery: DeliveryMetadata): string {
  const states = ['REQUIREMENT', 'DESIGN', 'SPEC', 'EXECUTION', 'CHECK', 'DONE'] as const;
  const activeIndex = states.indexOf(delivery.state);
  return states
    .map((state, index) => `${displayState(state).padEnd(12)} ${index < activeIndex || delivery.state === 'DONE' ? '✓' : index === activeIndex ? '●' : '○'}`)
    .join('\n');
}

function displaySpecPacks(delivery: DeliveryMetadata): string {
  if (delivery.specs.length === 0) return 'No Spec Packs';
  return delivery.specs
    .map((spec) => `${spec.id} ${spec.title} · ${displayState(spec.state)}`)
    .join('\n');
}

async function displayActivePlanProgress(root: string, delivery: DeliveryMetadata, activity: string): Promise<string | undefined> {
  const active = delivery.specs.find((spec) => spec.state !== 'DONE');
  if (!active || !['PLAN', 'CODE', 'CHECK'].includes(activity)) return undefined;
  try {
    const plan = await readFile(join(root, 'sdd', 'deliveries', delivery.id, 'specs', active.id, 'plan.md'), 'utf8');
    const progress = planProgress(plan);
    return `Plan\n────────────────────\n${progress.completed} / ${progress.total} tasks`;
  } catch {
    return undefined;
  }
}

function displayConfig(config: ProjectConfig): string {
  const preset = detectCheckPreset(config.checks) ?? 'node';
  return `version: ${config.version}\nexecution.method: ${config.execution.method}\nexecution.delegation: ${config.execution.delegation}\nchecks.preset: ${preset}`;
}

function parseExecutionStrategy(input: string): ProjectExecutionStrategy {
  if (input === 'auto' || input === 'inline' || input === 'subagent') return input;
  throw new Error('Strategy must be one of: auto, inline, subagent');
}

function parseDesignImpacts(input: readonly string[]): (typeof designImpacts)[number][] {
  if (input.some((impact) => !(designImpacts as readonly string[]).includes(impact))) {
    throw new Error(`Unsupported Design impact. Use one of: ${designImpacts.join(', ')}`);
  }
  return [...input] as (typeof designImpacts)[number][];
}

function writeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function promptTerminal(message: string): Promise<string> {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    readline.setPrompt(message);
    readline.prompt();
    for await (const line of readline) return line;
    return '';
  } finally {
    readline.close();
  }
}

type ApprovalOptions = { by?: string; yes?: boolean };

export async function runCli(args: string[], root = process.cwd(), dependencies: CliDependencies = {}): Promise<CliResult> {
  let stdout = '';
  let stderr = '';
  let exitCode = 0;
  const service = createSddService({ root });
  const agentContextService = createAgentContextService(service);
  const projectAgentInstaller = dependencies.projectAgentInstaller ?? createProjectAgentInstaller();
  const packageManifest = dependencies.packageManifest ?? currentPackageManifest;
  const program = new Command();
  program.name('sdd').exitOverride().configureOutput({
    writeOut: (value) => { stdout += value; },
    writeErr: (value) => { stderr += value; },
  });

  const isInteractive = dependencies.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const prompt = dependencies.prompt ?? promptTerminal;

  function requireApprovalOption(options: ApprovalOptions): void {
    if (!isInteractive && !options.yes) {
      throw new DomainError('APPROVAL_CONFIRMATION_REQUIRED', 'Use an interactive terminal to confirm, or supply --yes for non-interactive approval.');
    }
  }

  async function resolveApprover(options: ApprovalOptions): Promise<string> {
    const approvedBy = options.by === undefined ? await gitUserName(root) : options.by.trim();
    if (!approvedBy) throw new DomainError('APPROVER_REQUIRED', 'Set git config user.name or provide a non-blank --by name.');
    return approvedBy;
  }

  async function confirmInTerminal(lines: string[], hash: string): Promise<ApprovalConfirmation> {
    if (!isInteractive) return 'cli-non-tty';
    const digest = hash.slice(7);
    const answer = await prompt([...lines, `SHA-256: ${digest.slice(0, 8)}`, 'Enter the first 6 hex characters to confirm: '].join('\n'));
    if (answer.trim().toLowerCase() !== digest.slice(0, 6)) {
      throw new DomainError('APPROVAL_DECLINED', 'The confirmation prefix did not match.');
    }
    return 'cli-tty';
  }

  type AgentSyncOptions = { agents?: string; skills?: string; install?: boolean; registerCodex?: boolean };

  function agentSelection(options: AgentSyncOptions) {
    const selected = options.agents === undefined ? [] : parseAgentSelection(options.agents);
    if (options.registerCodex && !selected.includes('codex')) {
      throw new Error('--register-codex requires selecting codex');
    }
    return selected;
  }

  function skillSelection(options: AgentSyncOptions) {
    return options.skills === undefined ? undefined : parseSkillSelection(options.skills);
  }

  async function synchronizeAgents(agents: ReturnType<typeof agentSelection>, options: AgentSyncOptions): Promise<void> {
    const domainSkills = skillSelection(options);
    if (options.install) {
      await (dependencies.installCurrentPackage ?? installCurrentPackage)({
        root,
        packageName: packageManifest.name,
        version: packageManifest.version,
      });
    }
    const result = await projectAgentInstaller.sync(
      domainSkills === undefined ? { root, agents } : { root, agents, domainSkills },
    );
    stdout += `Shared Skills: ${sharedSkillPath}\n`;
    if (result.installed.length > 0) stdout += `Agent files installed or updated:\n${result.installed.map((path) => `- ${path}`).join('\n')}\n`;
    if (result.unchanged.length > 0) stdout += `Agent files already current:\n${result.unchanged.map((path) => `- ${path}`).join('\n')}\n`;
    if (result.warnings.length > 0) stdout += `Agent installation warnings:\n${result.warnings.map((warning) => `- ${warning}`).join('\n')}\n`;
    if (agents.length > 0) stdout += 'Project host adapters configured. Host loading has not been verified.\n';
    if (options.registerCodex) {
      await (dependencies.registerCodexProjectMarketplace ?? registerCodexProjectMarketplace)({ root });
      stdout += 'Registered the project-local Codex plugin. Reopen the project to check that Codex loads it.\n';
    } else if (agents.includes('codex')) {
      stdout += 'Codex registration was not run. To register this project-local plugin, rerun with --register-codex.\n';
    }
  }

  program.command('init')
    .option('--agents <agents>', 'install project Agent adapters: all|claude|codex|codebuddy|cursor')
    .option('--skills <skills>', 'select optional domain Skills: all|core|none|zbp-aio-integration|zbp-message-integration')
    .option('--install', 'add this exact package as a project dev dependency')
    .option('--register-codex', 'register the project-local Codex marketplace')
    .addOption(new Option('--checks-preset <preset>', 'select checks for a new Team SDD project configuration').choices(checkPresetNames))
    .action(async (options: AgentSyncOptions & { checksPreset?: CheckPreset }) => {
      const selection = agentSelection(options);
      skillSelection(options);
      const { checks } = await service.init({ checksPreset: options.checksPreset });
      const checkSource = {
        existing: '沿用已有配置',
        explicit: '显式指定',
        detected: '自动检测',
        default: '未检测到项目清单，使用默认值',
      }[checks.source];
      stdout += 'Initialized Team SDD repository.\n';
      stdout += `checks.preset: ${checks.preset}（${checkSource}）\n`;
      await synchronizeAgents(selection, options);
      if (selection.length === 0) stdout += 'No host adapter or MCP was configured by this command.\n';

      stdout += '\n开始使用 Team SDD\n';
      const hostsToCheck = selection.filter((agent) => agent !== 'codex' || options.registerCodex);
      if (hostsToCheck.length > 0) {
        stdout += '请在对应宿主中重新打开项目，再检查原生入口。\n';
        stdout += `${hostsToCheck.map((agent) => hostFirstRunChecks[agent]).join('\n')}\n\n`;
      }
      stdout += '在项目的 Agent 聊天中粘贴下面这句话，并附上你的需求或已有的 Delivery ID。\n';
      stdout += `请读取 ${sharedSkillPath}。先检查是否已有相关 Delivery，再按 Team SDD 开始或继续交付，并说明当前宿主能否派发独立审查子智能体。\n\n`;
      stdout += '走完整个交付时，每个 Spec 都需要独立子智能体审查。若当前宿主不支持，可先完成允许的步骤，再用支持该能力的宿主继续同一个 Delivery。\n';
    });

  const agents = program.command('agents');
  agents.command('sync')
    .option('--agents <agents>', 'also refresh selected host adapters')
    .option('--skills <skills>', 'select optional domain Skills: all|core|none|zbp-aio-integration|zbp-message-integration')
    .option('--register-codex')
    .action(async (options: AgentSyncOptions) => {
      await synchronizeAgents(agentSelection(options), options);
    });
  agents.command('remove')
    .requiredOption('--agents <agents>', 'remove managed host adapters: all|claude|codex|codebuddy|cursor')
    .action(async (options: { agents: string }) => {
      const selected = parseAgentSelection(options.agents);
      const result = await projectAgentInstaller.remove({ root, agents: selected });
      if (result.removed.length > 0) stdout += `Agent files removed:\n${result.removed.map((path) => `- ${path}`).join('\n')}\n`;
      else stdout += 'No managed Agent files to remove.\n';
    });
  agents.command('prune')
    .action(async () => {
      const result = await projectAgentInstaller.prune({ root });
      if (result.removed.length > 0) stdout += `Stale managed Agent files pruned:\n${result.removed.map((path) => `- ${path}`).join('\n')}\n`;
      else stdout += 'No stale managed Agent files found.\n';
    });

  program.command('new [deliveryId]')
    .requiredOption('--title <title>')
    .requiredOption('--type <type>')
    .action(async (deliveryId, options) => {
      const created = await service.createDelivery({ id: deliveryId, title: options.title, type: options.type });
      stdout += `Created ${created.deliveryId}.\n`;
    });

  program.command('list').option('--json').action(async (options: { json?: boolean }) => {
    const result = await service.listDeliveries();
    if (options.json) {
      stdout += writeJson(result);
      return;
    }
    if (result.deliveries.length === 0 && result.invalid.length === 0) {
      stdout += 'No Deliveries found.\n';
      return;
    }
    if (result.deliveries.length > 0) {
      stdout += `${result.deliveries.map((item) => {
        const detail = item.activeSpec
          ? `${item.activeSpec.id} / ${displayState(item.activity)} · ${item.completedSpecCount}/${item.specCount} specs`
          : item.specCount > 0
            ? `${displayState(item.activity)} · ${item.completedSpecCount}/${item.specCount} specs`
            : displayState(item.activity);
        return `${item.id} · ${item.title} · ${item.type} · ${item.state} (${detail})`;
      }).join('\n')}\n`;
    }
    if (result.invalid.length > 0) {
      stdout += `Invalid Deliveries:\n${result.invalid.map((item) => `- ${item.id} [${item.code}] ${item.message}`).join('\n')}\n`;
    }
  });

  program.command('status [deliveryId]').option('--json').action(async (deliveryId, options: { json?: boolean }) => {
    const status = await service.getStatus({ deliveryId });
    if (options.json) {
      stdout += writeJson(status);
      return;
    }
    const { delivery } = status;
    const next = await service.getNext({ deliveryId: delivery.id });
    const activeSpec = delivery.specs.find((spec) => spec.state !== 'DONE');
    const current = activeSpec && ['PLAN', 'CODE', 'CHECK'].includes(next.activity)
      ? `${activeSpec.id} / ${displayState(next.activity)}`
      : displayState(next.activity);
    const progress = await displayActivePlanProgress(root, delivery, next.activity);
    stdout += [
      `${delivery.id} · ${delivery.title}`,
      '',
      'Workflow',
      '────────────────────',
      displayWorkflow(delivery),
      '',
      'Spec Packs',
      '────────────────────',
      displaySpecPacks(delivery),
      '',
      'Current',
      '────────────────────',
      current,
      '',
      'Next',
      '────────────────────',
      `sdd next ${delivery.id}`,
      ...(progress ? ['', progress] : []),
      '',
    ].join('\n');
  });

  program.command('approve <deliveryId> <artifact>')
    .option('--by <name>', 'approver name (defaults to Git user.name)')
    .option('--yes', 'confirm non-interactive approval')
    .action(async (id: string, artifact: ApprovalArtifact, options: ApprovalOptions) => {
      const deliveryId = parseDeliveryId(id);
      requireApprovalOption(options);
      const approvedBy = await resolveApprover(options);
      const preview = await service.previewApproval({ deliveryId, artifact });
      const confirmation = await confirmInTerminal([
        `Approve ${artifact} for ${deliveryId} — ${preview.deliveryTitle}`,
        ...preview.paths,
        `Approver: ${approvedBy}`,
      ], preview.hash);
      await service.approve({ deliveryId, artifact, approvedBy, confirmation, expectedHash: preview.hash });
      stdout += `Approved ${artifact} for ${deliveryId}.\n`;
    });

  const execution = program.command('execution');
  execution.command('select <deliveryId>')
    .requiredOption('--method <method>', 'superpowers|native')
    .requiredOption('--delegation <delegation>', 'auto|inline|subagent (implementation only)')
    .requiredOption('--by <name>')
    .option('--reason <reason>')
    .action(async (deliveryId, options: { method: string; delegation: string; by: string; reason?: string }) => {
      if (!(executionMethods as readonly string[]).includes(options.method) || !(executionDelegations as readonly string[]).includes(options.delegation)) throw new Error('Use method superpowers|native and delegation auto|inline|subagent');
      await service.selectExecution({ deliveryId: parseDeliveryId(deliveryId), method: options.method as ExecutionMethod, delegation: options.delegation as ExecutionDelegation, selectedBy: options.by, reason: options.reason });
      stdout += `Recorded execution choice for ${deliveryId}. Independent Spec review remains mandatory.\n`;
    });

  const design = program.command('design');
  design.command('assess <deliveryId>')
    .requiredOption('--reason <reason>')
    .option('--impact <impacts...>')
    .option('--json')
    .action(async (deliveryId, options: { reason: string; impact?: string[]; json?: boolean }) => {
      const result = await service.assessDesign({ deliveryId: parseDeliveryId(deliveryId), reason: options.reason, impacts: parseDesignImpacts(options.impact ?? []) });
      stdout += options.json ? writeJson(result) : `Design recommendation: ${result.recommendation}\nImpacts: ${result.impacts.join(', ') || 'none'}\n`;
    });
  design.command('decide <deliveryId>')
    .requiredOption('--required <required>')
    .requiredOption('--reason <reason>')
    .option('--by <name>', 'approver name (defaults to Git user.name)')
    .option('--yes', 'confirm non-interactive decision')
    .action(async (id: string, options: ApprovalOptions & { required: string; reason: string }) => {
      if (!['true', 'false'].includes(options.required)) throw new Error('--required must be true or false');
      const deliveryId = parseDeliveryId(id);
      requireApprovalOption(options);
      const approvedBy = await resolveApprover(options);
      const { delivery } = await service.getStatus({ deliveryId });
      const decision = { deliveryId, approvedBy, required: options.required === 'true', reason: options.reason.trim() };
      const confirmation = await confirmInTerminal([
        `Record Design decision for ${deliveryId} — ${delivery.title}`,
        `Design required: ${decision.required}`,
        `Reason: ${decision.reason}`,
        `Approver: ${approvedBy}`,
      ], sha256(JSON.stringify(decision)));
      await service.decideDesign({ ...decision, confirmation });
      stdout += `Recorded human Design decision for ${deliveryId}.\n`;
    });

  program.command('verify [deliveryId]')
    .addOption(new Option('--hook', 'run repository Hook verification').conflicts('ci'))
    .addOption(new Option('--ci', 'run repository CI verification').conflicts('hook'))
    .option('--strict-active', 'require every Delivery to be complete in CI')
    .option('--json')
    .action(async (deliveryId: string | undefined, options: { hook?: boolean; ci?: boolean; strictActive?: boolean; json?: boolean }) => {
      const mode = options.hook ? 'hook' : options.ci ? 'ci' : undefined;
      if (options.strictActive && mode !== 'ci') throw new Error('--strict-active requires --ci');
      if (mode) {
        if (deliveryId) throw new Error(`${displayState(mode)} repository verification does not accept a Delivery ID`);
        const result = await service.verifyRepository({ mode, strictActive: options.strictActive });
        const label = mode === 'hook' ? 'Hook' : 'CI';
        if (!result.ok) exitCode = 2;
        if (options.json) {
          stdout += writeJson(result);
        } else {
          const errors = result.findings.filter((entry) => entry.severity !== 'info');
          const info = result.findings.filter((entry) => entry.severity === 'info');
          if (result.ok) stdout += `${label} repository verification passed.\n`;
          else stderr += `${displayFindings(mode === 'ci' ? 'CI 阻塞' : 'Hook repository verification failed.', errors)}\n`;
          if (info.length) stdout += `${displayFindings('进行中（信息）', info)}\n`;
        }
        return;
      }
      if (!deliveryId) throw new Error('Delivery ID is required for normal verification');
      const result = await service.verify({ deliveryId: parseDeliveryId(deliveryId) });
      if (result.ok) {
        stdout += options.json ? writeJson(result) : `Verification passed for ${deliveryId}.\n`;
        return;
      }
      exitCode = 2;
      if (options.json) stdout += writeJson(result);
      else stderr += `${displayFindings(`Cannot proceed from ${displayState(result.activity)}.`, result.findings)}\n`;
    });

  program.command('doctor')
    .option('--fix')
    .option('--json')
    .action(async (options: { fix?: boolean; json?: boolean }) => {
      const result = await service.doctor({ fix: options.fix === true });
      if (options.json) {
        stdout += writeJson(result);
        if (!result.ok) exitCode = 2;
        return;
      }
      if (result.fixes.length > 0) {
        stdout += `Fixed:\n${result.fixes.map((fix) => `- ${fix}`).join('\n')}\n`;
      }
      if (result.ok) {
        stdout += 'Doctor found no issues.\n';
        return;
      }
      exitCode = 2;
      stderr += `${displayFindings('Doctor found repository problems.', result.findings)}\n`;
    });

  program.command('inspect <deliveryId>').option('--json').action(async (deliveryId, options: { json?: boolean }) => {
    const result = await service.inspect({ deliveryId: parseDeliveryId(deliveryId) });
    if (options.json) {
      stdout += writeJson(result);
      return;
    }
    const approvals = (['requirement', 'design', 'spec'] as const)
      .map((artifact) => {
        const recorded = result.delivery.approvals[artifact];
        const status = !recorded ? 'not approved' : result.approvalsCurrent[artifact] ? 'current' : 'stale';
        if (!recorded) return `${artifact}: ${status}`;
        const method = recorded.confirmation
          ? `${recorded.confirmation} (${confirmationStrength(recorded.confirmation)})`
          : '历史审批（未记录确认方式）';
        return `${artifact}: ${status} · ${recorded.approvedBy} · ${method}`;
      })
      .join('\n');
    stdout += [
      `Inspection: ${deliveryId}`,
      '',
      'Delivery metadata',
      JSON.stringify(result.delivery, null, 2),
      '',
      `Current activity: ${displayState(result.activity)}`,
      `Active Spec: ${result.activeSpec ? `${result.activeSpec.id} / ${displayState(result.activeSpec.state)}` : 'none'}`,
      '',
      'Approval validity',
      approvals,
      '',
      'Next context',
      `Activity: ${displayState(result.next.activity)}`,
      `Required artifacts: ${result.next.requiredArtifacts.join(', ') || 'none'}`,
      '',
    ].join('\n');
    if (result.next.blockers.length > 0) {
      stdout += `${displayFindings(`Cannot proceed from ${displayState(result.next.activity)}.`, result.next.blockers)}\n`;
    }
  });

  program.command('events <deliveryId>').option('--json').action(async (deliveryId, options: { json?: boolean }) => {
    const result = await service.events({ deliveryId: parseDeliveryId(deliveryId) });
    if (options.json) {
      stdout += writeJson(result);
      return;
    }
    stdout += `Events: ${deliveryId}\n`;
    if (result.length === 0) {
      stdout += 'No events recorded.\n';
      return;
    }
    stdout += `${result.map((event, index) => `${index + 1}. ${event.type} · ${event.occurredAt}\n   ${JSON.stringify(event)}`).join('\n')}\n`;
  });

  const config = program.command('config');
  config.command('show').option('--json').action(async (options: { json?: boolean }) => {
    const result = await service.getConfig();
    stdout += options.json ? writeJson(result) : `${displayConfig(result)}\n`;
  });
  config.command('set <setting> <strategy>').option('--json').action(async (setting, strategy, options: { json?: boolean }) => {
    let updated;
    if (setting === 'execution.strategy' || setting === 'execution.delegation') updated = await service.setExecutionDefaults({ delegation: parseExecutionStrategy(strategy) });
    else if (setting === 'execution.method' && (executionMethods as readonly string[]).includes(strategy)) updated = await service.setExecutionDefaults({ method: strategy as ExecutionMethod });
    else if (setting === 'checks.preset' && (checkPresetNames as readonly string[]).includes(strategy)) updated = await service.setCheckPreset({ preset: strategy as CheckPreset });
    else throw new Error(`Use execution.method (superpowers|native), execution.delegation (auto|inline|subagent), checks.preset (${checkPresetNames.join('|')}), or the legacy execution.strategy alias`);
    stdout += options.json ? writeJson(updated) : `${displayConfig(updated)}\n`;
  });

  program.command('repair <deliveryId>')
    .addOption(new Option('--apply').conflicts('dryRun'))
    .addOption(new Option('--dry-run').conflicts('apply'))
    .option('--json')
    .action(async (deliveryId, options: { apply?: boolean; dryRun?: boolean; json?: boolean }) => {
      const result = await service.repair({ deliveryId: parseDeliveryId(deliveryId), apply: options.apply === true });
      if (options.json) {
        stdout += writeJson(result);
        if (result.findings.length > 0) exitCode = 2;
        return;
      }
      stdout += `${result.applied ? 'Repair applied' : 'Repair preview'}: ${deliveryId}\n`;
      stdout += result.actions.length > 0
        ? `${result.actions.map((action) => `- ${action}`).join('\n')}\n`
        : 'No derived paths need repair.\n';
      if (result.findings.length > 0) {
        exitCode = 2;
        stderr += `${displayFindings('Repair could not complete.', result.findings)}\n`;
      }
    });

  program.command('next [deliveryId]').option('--subagents').option('--no-subagents').action(async (deliveryId, options: { subagents?: boolean }) => {
    const result = await service.getNext({ deliveryId, capabilities: options.subagents === undefined ? undefined : { subagents: options.subagents } });
    stdout += `Delivery: ${result.deliveryId}\n`;
    stdout += `Activity: ${result.activity}\n`;
    stdout += `Provider: ${result.skillRuntime.provider}\n`;
    stdout += `Skills: ${result.skillRuntime.skills.join(', ')}\n`;
    stdout += `Adapter: ${result.skillRuntime.adapter}\n`;
    stdout += `Execution: ${result.skillRuntime.execution}\n`;
    stdout += `${result.skillRuntime.instructions.join('\n')}\n`;
    if (result.skillRuntime.blockers.length > 0) stdout += `${displayFindings('Skill runtime is blocked.', result.skillRuntime.blockers)}\n`;
    if (result.blockers.length > 0) stdout += `${displayFindings(`Cannot proceed from ${displayState(result.activity)}.`, result.blockers)}\n`;
    if (result.requiredArtifacts.length > 0) stdout += `Artifacts: ${result.requiredArtifacts.join(', ')}\n`;
  });

  const spec = program.command('spec');
  spec.command('create <deliveryId> <specId>')
    .requiredOption('--title <title>')
    .option('--depends-on <specIds...>')
    .option('--acceptance-criterion <criteria...>')
    .action(async (deliveryId, specId, options) => {
      await service.createSpecPack({
        deliveryId: parseDeliveryId(deliveryId),
        id: specId,
        title: options.title,
        dependencies: options.dependsOn,
        acceptanceCriteria: options.acceptanceCriterion,
      });
      stdout += `Created ${specId} for ${deliveryId}.\n`;
    });

  spec.command('update <deliveryId> <specId>')
    .option('--title <title>')
    .addOption(new Option('--depends-on <specIds...>').conflicts('clearDependencies'))
    .option('--clear-dependencies')
    .option('--acceptance-criterion <criteria...>')
    .action(async (deliveryId, specId, options) => {
      await service.updateSpecPack({
        deliveryId: parseDeliveryId(deliveryId), id: specId, title: options.title,
        dependencies: options.clearDependencies ? [] : options.dependsOn, acceptanceCriteria: options.acceptanceCriterion,
      });
      stdout += `Updated ${specId} for ${deliveryId}.\n`;
    });

  spec.command('remove <deliveryId> <specId>')
    .action(async (deliveryId, specId) => {
      await service.removeSpecPack({ deliveryId: parseDeliveryId(deliveryId), id: specId });
      stdout += `Archived ${specId} for ${deliveryId}.\n`;
    });

  program.command('submit <deliveryId> <kind>')
    .option('--spec <specId>', 'Spec Pack ID for Plan or Spec Check')
    .option('--tests <items...>')
    .option('--build <command>')
    .option('--static-check <items...>')
    .option('--integration <items...>')
    .option('--regression <items...>')
    .option('--delivery-acceptance <items...>')
    .option('--subagents')
    .option('--no-subagents')
    .action(async (deliveryId, kind, options) => {
      const result = await service.submitArtifact({
        deliveryId: parseDeliveryId(deliveryId),
        kind,
        specId: options.spec,
        capabilities: options.subagents === undefined ? undefined : { subagents: options.subagents },
        evidence: {
          tests: options.tests,
          build: options.build,
          staticChecks: options.staticCheck,
          integration: options.integration,
          regression: options.regression,
          deliveryAcceptance: options.deliveryAcceptance,
        },
      });
      if (!result.accepted) {
        exitCode = 2;
        stderr += `${displayFindings('Submission cannot progress.', result.findings)}\n`;
        return;
      }
      stdout += `Submitted ${kind} for ${deliveryId}.\n`;
    });

  const agent = program.command('agent');
  agent.command('context [deliveryId]')
    .option('--json')
    .option('--subagents')
    .option('--no-subagents')
    .option('--skills')
    .option('--slash-commands')
    .option('--worktrees')
    .option('--mcp')
    .option('--no-shell')
    .option('--no-file-read')
    .option('--no-file-write')
    .action(async (deliveryId, options) => {
      const capabilities = {
        ...(options.subagents === undefined ? {} : { subagents: Boolean(options.subagents) }),
        skills: Boolean(options.skills),
        slashCommands: Boolean(options.slashCommands),
        worktrees: Boolean(options.worktrees),
        mcp: Boolean(options.mcp),
        shell: options.shell !== false,
        fileRead: options.fileRead !== false,
        fileWrite: options.fileWrite !== false,
      };
      const context = await agentContextService.getContext({ deliveryId, capabilities });
      stdout += options.json ? `${JSON.stringify(context, null, 2)}\n` : `${context.prompt}\n`;
    });

  program.command('guard-hook')
    .option('--path <filePath>', 'check a single target path directly')
    .option('--payload <json>', 'evaluate a PreToolUse hook JSON payload')
    .action(async (options: { path?: string; payload?: string }) => {
      if (options.path) {
        const check = isGovernedStatePath(root, options.path);
        if (check.blocked) {
          exitCode = 2;
          stderr += `${displayFindings('Direct write to governed Team SDD state is blocked.', [{
            code: 'GOVERNED_STATE_WRITE_BLOCKED',
            message: `Blocked direct Agent write to governed Team SDD path ${check.relativePath ?? options.path}: ${check.reason}`,
            nextStep: 'Use Team SDD Core CLI or MCP tools instead of editing governed files directly.',
          }])}\n`;
        }
        return;
      }

      const raw = options.payload ?? await readStdinText();
      if (!raw.trim()) return;
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        exitCode = 2;
        stderr += '[GUARD_PAYLOAD_INVALID] Expected a valid JSON hook payload.\n';
        return;
      }
      const verdict = evaluateAgentHookPayload({ root, payload });
      if (!verdict.allowed) {
        exitCode = 2;
        stderr += `${displayFindings('Direct write to governed Team SDD state is blocked.', [{
          code: verdict.code,
          message: verdict.message,
          nextStep: verdict.nextStep,
        }])}\n`;
      }
    });

  const template = program.command('template');
  const projectChecksOrDefault = async () => service.getConfig().then((cfg) => cfg.checks).catch((error: unknown) => {
    if (error instanceof DomainError && error.code === 'INVALID_PROJECT_CONFIG' && error.message.includes('ENOENT')) {
      return undefined;
    }
    throw error;
  });
  for (const kind of ['requirement', 'design'] as const) {
    template.command(`${kind} <deliveryId>`).action(async (deliveryId) => {
      const { delivery } = await service.getStatus({ deliveryId: parseDeliveryId(deliveryId) });
      stdout += renderArtifactTemplate({ kind, delivery });
    });
  }
  for (const kind of ['spec', 'plan'] as const) {
    const label = kind === 'spec' ? 'Spec' : 'Plan';
    template.command(`${kind} <deliveryId>`)
      .option('--spec <specId>')
      .action(async (deliveryId, options: { spec?: string }) => {
        if (!options.spec) throw new Error(`${label} template requires --spec <specId>`);
        const parsedDeliveryId = parseDeliveryId(deliveryId);
        const { delivery } = await service.getStatus({ deliveryId: parsedDeliveryId });
        const specSummary = delivery.specs.find((spec) => spec.id === options.spec);
        if (!specSummary) throw new Error(`Spec Pack not found: ${options.spec}`);
        const [checks, specMarkdown] = kind === 'plan'
          ? await Promise.all([
              projectChecksOrDefault(),
              service.readArtifact({ deliveryId: parsedDeliveryId, specId: specSummary.id, kind: 'spec' }),
            ])
          : [undefined, undefined];
        stdout += renderArtifactTemplate({ kind, delivery, spec: specSummary, specMarkdown, checks });
      });
  }
  template.command('check <deliveryId>')
    .option('--spec <specId>')
    .action(async (deliveryId, options: { spec?: string }) => {
      const parsedDeliveryId = parseDeliveryId(deliveryId);
      const { delivery } = await service.getStatus({ deliveryId: parsedDeliveryId });
      let specSummary;
      if (options.spec) {
        specSummary = delivery.specs.find((spec) => spec.id === options.spec);
        if (!specSummary) throw new Error(`Spec Pack not found: ${options.spec}`);
      }
      const [checks, specMarkdown] = specSummary
        ? await Promise.all([
            projectChecksOrDefault(),
            service.readArtifact({ deliveryId: parsedDeliveryId, specId: specSummary.id, kind: 'spec' }),
          ])
        : [undefined, undefined];
      stdout += renderArtifactTemplate({ kind: 'check', delivery, spec: specSummary, specMarkdown, checks });
    });

  program.command('ui')
    .description('Start local read-only real-time SDD visualizer')
    .option('--port <port>', 'Port to listen on')
    .option('--host <host>', 'Listening hostname or IP (default 127.0.0.1)')
    .option('--no-open', 'Do not automatically open the browser')
    .action(async (options: { port?: string; host?: string; open?: boolean }) => {
      const explicitPort = options.port !== undefined;
      let port = 4173;
      if (explicitPort) {
        const parsed = Number(options.port);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
          throw new Error(`Invalid port: ${options.port}. Expected an integer between 0 and 65535.`);
        }
        port = parsed;
      }

      const handle = await startUiServer({ root, ...(explicitPort ? { port } : {}), host: options.host });

      const startupMessage = `Team SDD 只读实时可视化已启动：${handle.url}\n监听工作目录：${root}\n按 Ctrl+C 停止服务。\n`;
      if (dependencies.waitForUiShutdown) {
        stdout += startupMessage;
      } else {
        process.stdout.write(startupMessage);
      }

      if (options.open !== false) {
        (dependencies.openBrowser ?? openUrlInBrowser)(handle.url);
      }

      try {
        if (dependencies.waitForUiShutdown) {
          await dependencies.waitForUiShutdown(handle);
        } else {
          await new Promise<void>((resolve) => {
            const onSignal = () => {
              process.off('SIGINT', onSignal);
              process.off('SIGTERM', onSignal);
              resolve();
            };
            process.on('SIGINT', onSignal);
            process.on('SIGTERM', onSignal);
          });
        }
      } finally {
        await handle.close();
      }
    });

  try {
    await program.parseAsync(args, { from: 'user' });
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) return { exitCode, stdout, stderr };
    exitCode = exitCode || 1;
    const code = error instanceof DomainError && (error.code.startsWith('APPROVAL_') || error.code === 'APPROVER_REQUIRED')
      ? `[${error.code}] ` : '';
    stderr += `${code}${error instanceof Error ? error.message : String(error)}\n`;
  }
  return { exitCode, stdout, stderr };
}

async function main(): Promise<void> {
  const result = await runCli(process.argv.slice(2));
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}

function isCliEntrypoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isCliEntrypoint()) {
  void main();
}
