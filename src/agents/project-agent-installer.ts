import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { replaceTextFile } from '../storage/atomic-write.js';
import { approvalAskHosts, approvalAskRules } from './approval-permissions.js';
import { DomainError } from '../domain/errors.js';
import { claudePreToolUseHookCommand, claudePreToolUseMatcher, legacyClaudePreToolUseHookCommand } from '../integrations/agent-guard.js';
import {
  agentNames,
  domainSkillNames,
  type AgentInstallManifest,
  type AgentName,
  type AgentSelection,
  type DomainSkillName,
  type DomainSkillSelection,
  type ProjectAgentInspection,
  type ProjectAgentInstaller,
  type ProjectAgentRemoveResult,
  type ProjectAgentSyncResult,
} from './types.js';

const manifestRelativePath = '.sdd/runtime/agent-installations.json';
const mcpRelativePath = '.mcp.json';
const cursorMcpRelativePath = '.cursor/mcp.json';
const claudeSettingsRelativePath = '.claude/settings.json';
const codexPluginManifestPath = '.agents/plugins/team-sdd/.codex-plugin/plugin.json';
const teamSddMcpServer = {
  type: 'stdio',
  command: 'node',
  args: ['node_modules/@zbp/sdd/dist/mcp-server.js'],
};
const teamSddClaudeGuardHookEntry = {
  type: 'command',
  command: claudePreToolUseHookCommand,
};
const legacyClaudeGuardHookEntry = { type: 'command', command: legacyClaudePreToolUseHookCommand };
const teamSddClaudeGuardHook = {
  matcher: claudePreToolUseMatcher,
  hooks: [teamSddClaudeGuardHookEntry],
};

type ManagedFile = { agent: AgentName | 'shared'; source: string; destination: string };

// Keep the plugin and project distributions on the same authored Skill files.
const coreSkillAssets = {
  'team-sdd': [],
  requirement: [],
  'technical-design': ['technical-design.md'],
  'spec-split': [],
} as const;

const domainSkillAssets = {
  'zbp-aio-integration': ['boot-contract.md', 'iframe-contract.md', 'verification.md'],
  'zbp-message-integration': ['send-contract.md', 'verification.md'],
} as const;

const sharedSkillAssets = {
  ...coreSkillAssets,
  ...domainSkillAssets,
} as const;

function skillAssets(name: keyof typeof sharedSkillAssets, destinationRoot: string, agent: ManagedFile['agent']): ManagedFile[] {
  const sourceRoot = `../plugins/team-sdd/skills/${name}`;
  return [
    { agent, source: `${sourceRoot}/SKILL.md`, destination: `${destinationRoot}/${name}/SKILL.md` },
    ...sharedSkillAssets[name].map((reference) => ({
      agent,
      source: `${sourceRoot}/references/${reference}`,
      destination: `${destinationRoot}/${name}/references/${reference}`,
    })),
  ];
}

function packageTemplateRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates');
}

function digest(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function pathParts(relativePath: string): string[] {
  const normalized = relativePath.replaceAll('\\', '/');
  if (!normalized || normalized.startsWith('/') || normalized.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new DomainError('AGENT_PATH_UNSAFE', `Unsafe project-relative path: ${relativePath}`);
  }
  return normalized.split('/');
}

async function statOrMissing(path: string) {
  try {
    return await lstat(path);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function assertSafeDirectory(root: string, directoryRelativePath: string, create: boolean): Promise<void> {
  let current = root;
  for (const part of pathParts(directoryRelativePath)) {
    current = join(current, part);
    const metadata = await statOrMissing(current);
    if (!metadata) {
      if (!create) return;
      await mkdir(current);
      continue;
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new DomainError('AGENT_PATH_UNSAFE', `Agent directory must be a real directory: ${current}`);
    }
  }
}

async function assertSafeFile(root: string, relativePath: string): Promise<void> {
  const parts = pathParts(relativePath);
  if (parts.length > 1) await assertSafeDirectory(root, parts.slice(0, -1).join('/'), false);
  const target = join(root, relativePath);
  const metadata = await statOrMissing(target);
  if (metadata && (metadata.isSymbolicLink() || !metadata.isFile())) {
    throw new DomainError('AGENT_PATH_UNSAFE', `Agent file must be a real file: ${target}`);
  }
}

async function ensureSafeFileParent(root: string, relativePath: string): Promise<void> {
  const parent = dirname(relativePath);
  if (parent !== '.') await assertSafeDirectory(root, parent, true);
  await assertSafeFile(root, relativePath);
}

async function readOptionalFile(root: string, relativePath: string): Promise<string | undefined> {
  await assertSafeFile(root, relativePath);
  try {
    return await readFile(join(root, relativePath), 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

// Include all optional assets so an old selection can still be safely pruned.
function managedFileOwners(): Map<string, ManagedFile['agent']> {
  return new Map(outputFiles('', agentNames, domainSkillNames).map(({ destination, agent }) => [destination, agent]));
}

function parseManifest(raw: string | undefined): AgentInstallManifest {
  if (raw === undefined) return { version: 1, files: {} };
  try {
    const value = JSON.parse(raw) as AgentInstallManifest;
    if (value.version !== 1 || typeof value.files !== 'object' || value.files === null || Array.isArray(value.files)) {
      throw new Error('schema');
    }
    const owners = managedFileOwners();
    for (const [path, record] of Object.entries(value.files)) {
      if (!record || typeof record !== 'object' || Array.isArray(record)
        || owners.get(path) !== record.agent || !owners.has(path)
        || typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.sha256)) {
        throw new Error('invalid managed file record');
      }
    }
    if (
      value.domainSkills !== undefined
      && (!Array.isArray(value.domainSkills) || value.domainSkills.some((skill) => !(domainSkillNames as readonly string[]).includes(skill)))
    ) {
      throw new Error('schema');
    }
    if (value.managedEntries !== undefined) {
      if (!value.managedEntries || typeof value.managedEntries !== 'object' || Array.isArray(value.managedEntries)) {
        throw new Error('schema');
      }
      const { approvalAsk } = value.managedEntries;
      if (approvalAsk !== undefined && (!approvalAsk || typeof approvalAsk !== 'object' || Array.isArray(approvalAsk)
        || Object.entries(approvalAsk).some(([host, rules]) => !approvalAskHosts.some((candidate) => candidate === host)
          || !Array.isArray(rules) || rules.some((rule) => !approvalAskRules.includes(rule))))) {
        throw new Error('schema');
      }
      for (const key of ['mcp', 'cursorMcp', 'claudeGuardHook', 'claudeGuardHookPortable', 'codexMarketplace'] as const) {
        const flag = (value.managedEntries as Record<string, unknown>)[key];
        if (flag !== undefined && typeof flag !== 'boolean') {
          throw new Error('schema');
        }
      }
    }
    return value;
  } catch {
    throw new DomainError('AGENT_INSTALL_MANIFEST_INVALID', 'Team SDD Agent installation manifest is invalid.');
  }
}

function parseJsonObject(raw: string, code: string, label: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not object');
    return value as Record<string, unknown>;
  } catch {
    throw new DomainError(code, `${label} must contain a JSON object.`);
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  return isDeepStrictEqual(left, right);
}

export function hasTeamSddClaudeGuardHook(settings: unknown): boolean {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false;
  const hooks = (settings as Record<string, unknown>).hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return false;
  const preToolUse = (hooks as Record<string, unknown>).PreToolUse;
  if (!Array.isArray(preToolUse)) return false;
  return preToolUse.some((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const record = entry as Record<string, unknown>;
    if (record.matcher !== claudePreToolUseMatcher || !Array.isArray(record.hooks)) return false;
    return record.hooks.some((hook) => {
      if (!hook || typeof hook !== 'object' || Array.isArray(hook)) return false;
      const hookRecord = hook as Record<string, unknown>;
      return hookRecord.type === 'command' && hookRecord.command === claudePreToolUseHookCommand;
    });
  });
}

async function desiredCodexMarketplace(templateRoot: string): Promise<Record<string, unknown>> {
  return parseJsonObject(await readFile(join(templateRoot, 'codex/plugins/marketplace.json'), 'utf8'), 'CODEX_MARKETPLACE_INVALID', 'Template Codex marketplace');
}

function codexMarketplaceMatches(marketplace: Record<string, unknown>): unknown[] {
  if (!Array.isArray(marketplace.plugins)) throw new DomainError('CODEX_MARKETPLACE_INVALID', 'Codex marketplace plugins must be an array.');
  return marketplace.plugins.filter((plugin) => typeof plugin === 'object' && plugin !== null && (plugin as { name?: unknown }).name === 'team-sdd');
}

function isLegacyTeamSddMarketplacePlugin(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const plugin = value as Record<string, unknown>;
  return plugin.name === 'team-sdd'
    && plugin.source === './plugins/team-sdd'
    && plugin.description === 'Project-local Team SDD workflow commands.'
    && (plugin.version === '0.1.0' || plugin.version === '0.1.1');
}

function resolveDomainSkills(explicit: DomainSkillSelection | undefined, manifest: AgentInstallManifest): DomainSkillSelection {
  if (explicit !== undefined) return [...explicit];
  if (manifest.domainSkills !== undefined) return [...manifest.domainSkills];
  return [...domainSkillNames];
}

function outputFiles(templateRoot: string, agents: AgentSelection, domainSkills: DomainSkillSelection): ManagedFile[] {
  const actions = ['new', 'status', 'next', 'approve', 'doctor'] as const;
  const selectedSharedSkills: (keyof typeof sharedSkillAssets)[] = [
    ...(Object.keys(coreSkillAssets) as (keyof typeof coreSkillAssets)[]),
    ...domainSkills,
  ];
  const files = selectedSharedSkills.flatMap((name) => skillAssets(name, '.agents/skills', 'shared'));
  if (agents.includes('claude')) {
    for (const action of actions) files.push({ agent: 'claude', source: `claude/commands/sdd/${action}.md`, destination: `.claude/commands/sdd/${action}.md` });
    files.push({ agent: 'claude', source: 'claude/skills/team-sdd/SKILL.md', destination: '.claude/skills/team-sdd/SKILL.md' });
  }
  if (agents.includes('codebuddy')) {
    for (const action of actions) files.push({ agent: 'codebuddy', source: `codebuddy/.codebuddy/commands/sdd/${action}.md`, destination: `.codebuddy/commands/sdd/${action}.md` });
    files.push({ agent: 'codebuddy', source: 'codebuddy/.codebuddy/skills/team-sdd/SKILL.md', destination: '.codebuddy/skills/team-sdd/SKILL.md' });
  }
  if (agents.includes('codex')) {
    files.push({ agent: 'codex', source: 'codex/plugins/team-sdd/.codex-plugin/plugin.json', destination: codexPluginManifestPath });
    files.push({ agent: 'codex', source: 'codex/plugins/team-sdd/.mcp.json', destination: '.agents/plugins/team-sdd/.mcp.json' });
    // Preserve existing Codex plugin paths; these are generated copies, not a second source.
    for (const name of ['technical-design', ...domainSkills] as const) {
      files.push(...skillAssets(name, '.agents/plugins/team-sdd/skills', 'codex'));
    }
    for (const action of actions) files.push({ agent: 'codex', source: `codex/plugins/team-sdd/skills/sdd-${action}/SKILL.md`, destination: `.agents/plugins/team-sdd/skills/sdd-${action}/SKILL.md` });
  }
  if (agents.includes('cursor')) {
    files.push({ agent: 'cursor', source: 'cursor/.cursor/rules/team-sdd.mdc', destination: '.cursor/rules/team-sdd.mdc' });
  }
  return files.map((file) => ({ ...file, source: join(templateRoot, file.source) }));
}

export function parseSkillSelection(input: string): DomainSkillSelection {
  const values = input.split(',').map((value) => value.trim());
  if (values.some((value) => !value)) throw new DomainError('INVALID_SKILL_SELECTION', 'Skill selection cannot contain an empty value.');
  if (values.includes('all')) {
    if (values.length !== 1) throw new DomainError('INVALID_SKILL_SELECTION', 'all cannot be combined with another Skill.');
    return [...domainSkillNames];
  }
  if (values.includes('core') || values.includes('none')) {
    if (values.length !== 1) throw new DomainError('INVALID_SKILL_SELECTION', 'core/none cannot be combined with another Skill.');
    return [];
  }
  const unknown = values.find((value) => !(domainSkillNames as readonly string[]).includes(value));
  if (unknown) throw new DomainError('INVALID_SKILL_SELECTION', `Unknown domain Skill: ${unknown}`);
  if (new Set(values).size !== values.length) throw new DomainError('INVALID_SKILL_SELECTION', 'Skill selection cannot contain duplicates.');
  return domainSkillNames.filter((skill) => values.includes(skill));
}

export function parseAgentSelection(input: string): AgentSelection {
  const values = input.split(',').map((value) => value.trim());
  if (values.some((value) => !value)) throw new DomainError('INVALID_AGENT_SELECTION', 'Agent selection cannot contain an empty value.');
  if (values.includes('all')) {
    if (values.length !== 1) throw new DomainError('INVALID_AGENT_SELECTION', 'all cannot be combined with another Agent.');
    return [...agentNames];
  }
  const unknown = values.find((value) => !(agentNames as readonly string[]).includes(value));
  if (unknown) throw new DomainError('INVALID_AGENT_SELECTION', `Unknown Agent: ${unknown}`);
  if (new Set(values).size !== values.length) throw new DomainError('INVALID_AGENT_SELECTION', 'Agent selection cannot contain duplicates.');
  return agentNames.filter((agent) => values.includes(agent));
}

async function removeEmptyManagedAncestors(root: string, relativeFilePath: string): Promise<void> {
  const parts = pathParts(relativeFilePath).slice(0, -1);
  while (parts.length > 0) {
    const dirPath = join(root, ...parts);
    try {
      const entries = await readdir(dirPath);
      if (entries.length > 0) break;
      await rmdir(dirPath);
    } catch {
      break;
    }
    parts.pop();
  }
}

type RemovalEdit = { path: string; before: string; after?: string };

async function planMcpRemoval(root: string, relativePath: string): Promise<RemovalEdit | undefined> {
  const existing = await readOptionalFile(root, relativePath);
  if (!existing) return;
  const config = parseJsonObject(existing, 'MCP_CONFIG_INVALID', `Project ${relativePath}`);
  const servers = config.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return;
  const record = { ...(servers as Record<string, unknown>) };
  if (!sameJson(record['team-sdd'], teamSddMcpServer)) return;
  delete record['team-sdd'];
  return { path: relativePath, before: existing, after: `${JSON.stringify({ ...config, mcpServers: record }, null, 2)}\n` };
}

function approvalPermissions(settings: Record<string, unknown>, path: string) {
  const permissions = settings.permissions ?? {};
  if (typeof permissions !== 'object' || Array.isArray(permissions)) {
    throw new DomainError('AGENT_APPROVAL_PERMISSIONS_INVALID', `${path} permissions must be an object.`);
  }
  const record = permissions as Record<string, unknown>;
  const ask = record.ask ?? [];
  if (!Array.isArray(ask) || ask.some((rule) => typeof rule !== 'string')) {
    throw new DomainError('AGENT_APPROVAL_PERMISSIONS_INVALID', `${path} permissions.ask must be an array of strings.`);
  }
  return { record, ask: ask as string[] };
}

async function planClaudeGuardRemoval(root: string, portable: boolean): Promise<RemovalEdit | undefined> {
  const existing = await readOptionalFile(root, claudeSettingsRelativePath);
  if (!existing) return;
  const settings = parseJsonObject(existing, 'CLAUDE_SETTINGS_INVALID', 'Project .claude/settings.json');
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return;
  const hooksRecord = { ...(hooks as Record<string, unknown>) };
  if (!Array.isArray(hooksRecord.PreToolUse)) return;
  let changed = false;
  const updatedPreToolUse: unknown[] = [];
  for (const entry of hooksRecord.PreToolUse) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      updatedPreToolUse.push(entry);
      continue;
    }
    const rec = entry as Record<string, unknown>;
    if (rec.matcher !== claudePreToolUseMatcher || !Array.isArray(rec.hooks)) {
      updatedPreToolUse.push(entry);
      continue;
    }
    const remainingHooks = rec.hooks.filter((h) => !sameJson(h, portable ? teamSddClaudeGuardHookEntry : legacyClaudeGuardHookEntry));
    if (remainingHooks.length !== rec.hooks.length) {
      changed = true;
      if (remainingHooks.length > 0) {
        updatedPreToolUse.push({ ...rec, hooks: remainingHooks });
      }
      continue;
    }
    updatedPreToolUse.push(entry);
  }
  if (!changed) return;
  hooksRecord.PreToolUse = updatedPreToolUse;
  return { path: claudeSettingsRelativePath, before: existing, after: `${JSON.stringify({ ...settings, hooks: hooksRecord }, null, 2)}\n` };
}

async function planCodexMarketplaceRemoval(root: string, templateRoot: string): Promise<RemovalEdit | undefined> {
  const marketplacePath = '.agents/plugins/marketplace.json';
  const existing = await readOptionalFile(root, marketplacePath);
  if (!existing) return;
  const marketplace = parseJsonObject(existing, 'CODEX_MARKETPLACE_INVALID', 'Codex marketplace');
  const templateMarketplace = parseJsonObject(
    await readFile(join(templateRoot, 'codex/plugins/marketplace.json'), 'utf8'),
    'CODEX_MARKETPLACE_INVALID',
    'Template Codex marketplace',
  );
  const desiredPlugin = Array.isArray(templateMarketplace.plugins) ? templateMarketplace.plugins[0] : undefined;
  if (!Array.isArray(marketplace.plugins)) return;
  const filtered = marketplace.plugins.filter((plugin) => !(
    (desiredPlugin !== undefined && sameJson(plugin, desiredPlugin))
    || isLegacyTeamSddMarketplacePlugin(plugin)
  ));
  if (filtered.length === marketplace.plugins.length) return;
  return { path: marketplacePath, before: existing, after: `${JSON.stringify({ ...marketplace, plugins: filtered }, null, 2)}\n` };
}

export function createProjectAgentInstaller(input: { templateRoot?: string } = {}): ProjectAgentInstaller {
  const templateRoot = input.templateRoot ?? packageTemplateRoot();

  async function readSource(file: ManagedFile): Promise<string> {
    return readFile(file.source, 'utf8');
  }

  async function inspect(input: { root: string; agents: AgentSelection; domainSkills?: DomainSkillSelection }): Promise<readonly ProjectAgentInspection[]> {
    const manifest = parseManifest(await readOptionalFile(input.root, manifestRelativePath));
    const domainSkills = resolveDomainSkills(input.domainSkills, manifest);
    const findings: ProjectAgentInspection[] = [];
    for (const file of outputFiles(templateRoot, input.agents, domainSkills)) {
      const current = await readOptionalFile(input.root, file.destination);
      if (current === undefined) {
        findings.push({ path: file.destination, status: 'missing' });
        continue;
      }
      const recorded = manifest.files[file.destination];
      findings.push({ path: file.destination, status: recorded?.sha256 === digest(current) ? 'present' : 'conflict' });
    }
    if (input.agents.includes('codex')) {
      const path = '.agents/plugins/marketplace.json';
      const raw = await readOptionalFile(input.root, path);
      if (raw === undefined) findings.push({ path, status: 'missing' });
      else {
        const desired = await desiredCodexMarketplace(templateRoot);
        const expected = (desired.plugins as unknown[])[0];
        const marketplace = parseJsonObject(raw, 'CODEX_MARKETPLACE_INVALID', 'Codex marketplace');
        const matches = codexMarketplaceMatches(marketplace);
        findings.push({ path, status: matches.length === 0 ? 'missing' : matches.length === 1 && sameJson(matches[0], expected) ? 'present' : 'conflict' });
      }
    }
    return findings;
  }

  async function sync(input: { root: string; agents: AgentSelection; domainSkills?: DomainSkillSelection }): Promise<ProjectAgentSyncResult> {
    const root = resolve(input.root);
    const manifestBefore = await readOptionalFile(root, manifestRelativePath);
    const manifest = parseManifest(manifestBefore);
    const hadManagedMcpAgentBeforeSync = Object.values(manifest.files).some(
      (record) => record.agent === 'claude' || record.agent === 'codebuddy',
    );
    const hadManagedCodexPluginBeforeSync = manifest.files[codexPluginManifestPath]?.agent === 'codex';
    const domainSkills = resolveDomainSkills(input.domainSkills, manifest);
    const files = outputFiles(templateRoot, input.agents, domainSkills);
    const sources = await Promise.all(files.map(async (file) => ({ file, content: await readSource(file) })));
    const installed: string[] = [];
    const unchanged: string[] = [];

    for (const { file, content } of sources) {
      const current = await readOptionalFile(root, file.destination);
      if (current === undefined) continue;
      if (current === content) {
        unchanged.push(file.destination);
        continue;
      }
      if (manifest.files[file.destination]?.sha256 !== digest(current)) {
        throw new DomainError('AGENT_FILE_CONFLICT', `Refusing to overwrite user-modified Agent file: ${file.destination}`);
      }
    }

    let mcpContent: string | undefined;
    let mcpBefore: string | undefined;
    if (input.agents.includes('claude') || input.agents.includes('codebuddy')) {
      const existing = mcpBefore = await readOptionalFile(root, mcpRelativePath);
      if (existing === undefined) {
        mcpContent = `${JSON.stringify({ mcpServers: { 'team-sdd': teamSddMcpServer } }, null, 2)}\n`;
      } else {
        const config = parseJsonObject(existing, 'MCP_CONFIG_INVALID', 'Project .mcp.json');
        const servers = config.mcpServers;
        if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) {
          throw new DomainError('MCP_CONFIG_INVALID', 'Project .mcp.json mcpServers must be an object.');
        }
        const mergedServers = { ...(servers as Record<string, unknown> | undefined) };
        if (mergedServers['team-sdd'] !== undefined && !sameJson(mergedServers['team-sdd'], teamSddMcpServer)) {
          throw new DomainError('MCP_SERVER_CONFLICT', 'Project .mcp.json already defines a different team-sdd server.');
        }
        if (mergedServers['team-sdd'] === undefined) {
          mcpContent = `${JSON.stringify({ ...config, mcpServers: { ...mergedServers, 'team-sdd': teamSddMcpServer } }, null, 2)}\n`;
        }
      }
    }

    let cursorMcpContent: string | undefined;
    let cursorMcpBefore: string | undefined;
    if (input.agents.includes('cursor')) {
      const existing = cursorMcpBefore = await readOptionalFile(root, cursorMcpRelativePath);
      if (existing === undefined) {
        cursorMcpContent = `${JSON.stringify({ mcpServers: { 'team-sdd': teamSddMcpServer } }, null, 2)}\n`;
      } else {
        const config = parseJsonObject(existing, 'CURSOR_MCP_CONFIG_INVALID', 'Project .cursor/mcp.json');
        const servers = config.mcpServers;
        if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) {
          throw new DomainError('CURSOR_MCP_CONFIG_INVALID', 'Project .cursor/mcp.json mcpServers must be an object.');
        }
        const mergedServers = { ...(servers as Record<string, unknown> | undefined) };
        if (mergedServers['team-sdd'] !== undefined && !sameJson(mergedServers['team-sdd'], teamSddMcpServer)) {
          throw new DomainError('CURSOR_MCP_SERVER_CONFLICT', 'Project .cursor/mcp.json already defines a different team-sdd server.');
        }
        if (mergedServers['team-sdd'] === undefined) {
          cursorMcpContent = `${JSON.stringify({ ...config, mcpServers: { ...mergedServers, 'team-sdd': teamSddMcpServer } }, null, 2)}\n`;
        }
      }
    }

    let claudeSettingsContent: string | undefined;
    let claudeSettingsBefore: string | undefined;
    if (input.agents.includes('claude')) {
      const existing = claudeSettingsBefore = await readOptionalFile(root, claudeSettingsRelativePath);
      if (existing === undefined) {
        claudeSettingsContent = `${JSON.stringify({ hooks: { PreToolUse: [teamSddClaudeGuardHook] } }, null, 2)}\n`;
      } else {
        const settings = parseJsonObject(existing, 'CLAUDE_SETTINGS_INVALID', 'Project .claude/settings.json');
        const hooks = settings.hooks;
        if (hooks !== undefined && (!hooks || typeof hooks !== 'object' || Array.isArray(hooks))) {
          throw new DomainError('CLAUDE_SETTINGS_INVALID', 'Project .claude/settings.json hooks must be an object.');
        }
        const hooksRecord = { ...(hooks as Record<string, unknown> | undefined) };
        const preToolUse = hooksRecord.PreToolUse;
        if (preToolUse !== undefined && !Array.isArray(preToolUse)) {
          throw new DomainError('CLAUDE_SETTINGS_INVALID', 'Project .claude/settings.json hooks.PreToolUse must be an array.');
        }
        let migrated = false;
        const existingPreToolUse = (Array.isArray(preToolUse) ? preToolUse : []).map((entry: unknown) => {
          if (!manifest.managedEntries?.claudeGuardHook || manifest.managedEntries.claudeGuardHookPortable || !entry || typeof entry !== 'object') return entry;
          const record = entry as Record<string, unknown>;
          if (record.matcher !== claudePreToolUseMatcher || !Array.isArray(record.hooks)) return entry;
          const hooks = record.hooks.map((hook: unknown) => {
            if (!sameJson(hook, legacyClaudeGuardHookEntry)) return hook;
            migrated = true;
            return teamSddClaudeGuardHookEntry;
          });
          return { ...record, hooks };
        });
        if (migrated || !hasTeamSddClaudeGuardHook(settings)) {
          claudeSettingsContent = `${JSON.stringify({
            ...settings,
            hooks: {
              ...hooksRecord,
              PreToolUse: migrated ? existingPreToolUse : [...existingPreToolUse, teamSddClaudeGuardHook],
            },
          }, null, 2)}\n`;
        }
      }
    }

    let marketplaceContent: string | undefined;
    let marketplaceBefore: string | undefined;
    if (input.agents.includes('codex')) {
      const marketplacePath = '.agents/plugins/marketplace.json';
      const templateMarketplace = await desiredCodexMarketplace(templateRoot);
      const desiredPlugin = (templateMarketplace.plugins as unknown[])[0];
      const existing = marketplaceBefore = await readOptionalFile(root, marketplacePath);
      if (existing === undefined) {
        marketplaceContent = `${JSON.stringify(templateMarketplace, null, 2)}\n`;
      } else {
        const marketplace = parseJsonObject(existing, 'CODEX_MARKETPLACE_INVALID', 'Codex marketplace');
        const matches = codexMarketplaceMatches(marketplace);
        const plugins = marketplace.plugins as unknown[];
        if (matches.length > 1) throw new DomainError('CODEX_MARKETPLACE_CONFLICT', 'Codex marketplace defines multiple team-sdd plugins.');
        if (matches.length > 0 && !sameJson(matches[0], desiredPlugin)) {
          if (!isLegacyTeamSddMarketplacePlugin(matches[0])) {
            throw new DomainError('CODEX_MARKETPLACE_CONFLICT', 'Codex marketplace already defines a different team-sdd plugin.');
          }
          marketplaceContent = `${JSON.stringify({
            ...marketplace,
            plugins: plugins.map((plugin) => plugin === matches[0] ? desiredPlugin : plugin),
          }, null, 2)}\n`;
        }
        if (matches.length === 0) marketplaceContent = `${JSON.stringify({ ...marketplace, plugins: [...plugins, desiredPlugin] }, null, 2)}\n`;
      }
    }

    const edits: { path: string; before: string | undefined; after: string }[] = [];
    function stageSyncFile(path: string, after: string, before: string | undefined): void {
      if (after !== before) edits.push({ path, before, after });
    }

    for (const { file, content } of sources) {
      const current = await readOptionalFile(root, file.destination);
      if (current === content) {
        manifest.files[file.destination] = { sha256: digest(content), agent: file.agent };
        continue;
      }
      if (current !== undefined && manifest.files[file.destination]?.sha256 !== digest(current)) {
        throw new DomainError('AGENT_FILE_CONFLICT', `Agent file changed during sync: ${file.destination}`);
      }
      stageSyncFile(file.destination, content, current);
      manifest.files[file.destination] = { sha256: digest(content), agent: file.agent };
      installed.push(file.destination);
    }
    if (mcpContent) {
      stageSyncFile(mcpRelativePath, mcpContent, mcpBefore);
      manifest.managedEntries = { ...manifest.managedEntries, mcp: true };
    } else if (
      (input.agents.includes('claude') || input.agents.includes('codebuddy'))
      && manifest.managedEntries?.mcp === undefined
    ) {
      manifest.managedEntries = {
        ...manifest.managedEntries,
        // An absent MCP flag is legacy only if Claude or CodeBuddy files existed before this sync.
        mcp: hadManagedMcpAgentBeforeSync,
      };
    }
    if (cursorMcpContent) {
      stageSyncFile(cursorMcpRelativePath, cursorMcpContent, cursorMcpBefore);
      manifest.managedEntries = { ...manifest.managedEntries, cursorMcp: true };
    }
    if (claudeSettingsContent) {
      manifest.managedEntries = { ...manifest.managedEntries, claudeGuardHook: true, claudeGuardHookPortable: true };
    }
    for (const host of approvalAskHosts) {
      if (!input.agents.includes(host)) continue;
      const path = `.${host}/settings.json`;
      const before = host === 'claude' ? claudeSettingsBefore : await readOptionalFile(root, path);
      const content = host === 'claude' ? claudeSettingsContent ?? before : before;
      const settings = parseJsonObject(content ?? '{}', 'AGENT_APPROVAL_PERMISSIONS_INVALID', path);
      const { record, ask } = approvalPermissions(settings, path);
      const added = approvalAskRules.filter((rule) => !ask.includes(rule));
      if (added.length > 0) {
        settings.permissions = { ...record, ask: [...ask, ...added] };
        const owned = manifest.managedEntries?.approvalAsk?.[host] ?? [];
        manifest.managedEntries = {
          ...manifest.managedEntries,
          approvalAsk: { ...manifest.managedEntries?.approvalAsk, [host]: [...new Set([...owned, ...added])] },
        };
        stageSyncFile(path, `${JSON.stringify(settings, null, 2)}\n`, before);
      } else if (content !== undefined) {
        stageSyncFile(path, content, before);
      }
    }
    if (marketplaceContent) {
      stageSyncFile('.agents/plugins/marketplace.json', marketplaceContent, marketplaceBefore);
      manifest.managedEntries = { ...manifest.managedEntries, codexMarketplace: true };
    } else if (input.agents.includes('codex') && manifest.managedEntries?.codexMarketplace === undefined) {
      manifest.managedEntries = {
        ...manifest.managedEntries,
        // An absent Codex flag is legacy only if Codex files existed before this sync.
        codexMarketplace: hadManagedCodexPluginBeforeSync,
      };
    }

    manifest.domainSkills = domainSkills;
    stageSyncFile(manifestRelativePath, `${JSON.stringify(manifest, null, 2)}\n`, manifestBefore);
    const applied: typeof edits = [];
    try {
      for (const edit of edits) {
        await ensureSafeFileParent(root, edit.path);
        if (await readOptionalFile(root, edit.path) !== edit.before) {
          throw new DomainError('AGENT_FILE_CONFLICT', `Agent file changed during sync: ${edit.path}`);
        }
        const target = join(root, edit.path);
        if (edit.before === undefined) await writeFile(target, edit.after, { encoding: 'utf8', flag: 'wx' });
        else await replaceTextFile(target, edit.after);
        applied.push(edit);
      }
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      for (const edit of applied.reverse()) {
        try {
          if (await readOptionalFile(root, edit.path) !== edit.after) {
            throw new DomainError('AGENT_FILE_CONFLICT', `Agent file changed before rollback: ${edit.path}`);
          }
          const target = join(root, edit.path);
          if (edit.before === undefined) await unlink(target);
          else await replaceTextFile(target, edit.before);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length) {
        throw new DomainError('AGENT_SYNC_ROLLBACK_FAILED', `Agent sync failed and could not fully restore the original files: ${[error, ...rollbackErrors].map(String).join('; ')}`);
      }
      throw error;
    }
    return { installed, unchanged, warnings: [] };
  }

  async function applyRemoval(
    root: string,
    manifest: AgentInstallManifest,
    manifestBefore: string | undefined,
    targets: readonly string[],
    configEdits: readonly RemovalEdit[] = [],
  ): Promise<ProjectAgentRemoveResult> {
    const removed: string[] = [];
    const skipped: string[] = [];
    const edits = [...configEdits];
    for (const target of targets) {
      const record = manifest.files[target];
      if (!record) continue;
      const current = await readOptionalFile(root, target);
      if (current === undefined) {
        skipped.push(target);
      } else {
        if (digest(current) !== record.sha256) {
          throw new DomainError('AGENT_FILE_CONFLICT', `Refusing to remove user-modified Agent file: ${target}`);
        }
        edits.push({ path: target, before: current });
        removed.push(target);
      }
      delete manifest.files[target];
    }
    if (manifestBefore !== undefined && (targets.length > 0 || configEdits.length > 0)) {
      edits.push({ path: manifestRelativePath, before: manifestBefore, after: `${JSON.stringify(manifest, null, 2)}\n` });
    }

    const applied: RemovalEdit[] = [];
    try {
      for (const edit of edits) {
        if (await readOptionalFile(root, edit.path) !== edit.before) {
          throw new DomainError('AGENT_FILE_CONFLICT', `Agent file changed during removal: ${edit.path}`);
        }
        const path = join(root, edit.path);
        if (edit.after === undefined) {
          await unlink(path);
          applied.push(edit);
        } else {
          applied.push(edit); // A failed write may already have truncated the file.
          await writeFile(path, edit.after, 'utf8');
        }
      }
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      for (const edit of applied.reverse()) {
        try {
          await assertSafeFile(root, edit.path);
          await writeFile(join(root, edit.path), edit.before, {
            encoding: 'utf8', flag: edit.after === undefined ? 'wx' : 'w',
          });
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length) {
        throw new DomainError('AGENT_REMOVAL_ROLLBACK_FAILED', `Agent removal failed and could not fully restore the original files: ${[error, ...rollbackErrors].map(String).join('; ')}`);
      }
      throw error;
    }
    for (const target of removed) await removeEmptyManagedAncestors(root, target);
    return { removed, skipped };
  }

  async function remove(input: { root: string; agents: AgentSelection }): Promise<ProjectAgentRemoveResult> {
    const root = resolve(input.root);
    const manifestBefore = await readOptionalFile(root, manifestRelativePath);
    const manifest = parseManifest(manifestBefore);
    const toRemove = Object.entries(manifest.files)
      .filter(([, record]) => record.agent !== 'shared' && input.agents.includes(record.agent))
      .map(([path]) => path);
    const removedMcpAgent = toRemove.some((path) => {
      const agent = manifest.files[path]?.agent;
      return agent === 'claude' || agent === 'codebuddy';
    });

    const removing = new Set(toRemove);
    const configEdits: RemovalEdit[] = [];
    const stage = (edit: RemovalEdit | undefined) => { if (edit) configEdits.push(edit); };

    const remainingAgents = new Set<AgentName>();
    for (const [path, record] of Object.entries(manifest.files)) {
      if (!removing.has(path) && record.agent !== 'shared') remainingAgents.add(record.agent);
    }

    for (const host of approvalAskHosts) {
      if (!input.agents.includes(host) || !manifest.managedEntries) continue;
      const managed = manifest.managedEntries;
      let edit: RemovalEdit | undefined;
      if (host === 'claude' && managed.claudeGuardHook) {
        edit = await planClaudeGuardRemoval(root, managed.claudeGuardHookPortable === true);
        delete managed.claudeGuardHook;
        delete managed.claudeGuardHookPortable;
      }
      const owned = managed.approvalAsk?.[host];
      if (owned?.length) {
        const path = `.${host}/settings.json`;
        const before = edit?.before ?? await readOptionalFile(root, path);
        if (before !== undefined) {
          const settings = parseJsonObject(edit?.after ?? before, 'AGENT_APPROVAL_PERMISSIONS_INVALID', path);
          const { record, ask } = approvalPermissions(settings, path);
          const kept = ask.filter((rule) => !owned.some((candidate) => candidate === rule));
          if (kept.length !== ask.length) {
            settings.permissions = { ...record, ask: kept };
            edit = { path, before, after: `${JSON.stringify(settings, null, 2)}\n` };
          }
        }
        delete managed.approvalAsk?.[host];
        if (Object.keys(managed.approvalAsk ?? {}).length === 0) delete managed.approvalAsk;
      }
      stage(edit);
    }
    const ownsMcp = manifest.managedEntries?.mcp === true
      || (manifest.managedEntries?.mcp === undefined && removedMcpAgent);
    if ((input.agents.includes('claude') || input.agents.includes('codebuddy'))
      && !remainingAgents.has('claude') && !remainingAgents.has('codebuddy')
      && ownsMcp) {
      stage(await planMcpRemoval(root, mcpRelativePath));
      if (manifest.managedEntries) delete manifest.managedEntries.mcp;
    }
    if (input.agents.includes('cursor') && manifest.managedEntries?.cursorMcp) {
      stage(await planMcpRemoval(root, cursorMcpRelativePath));
      delete manifest.managedEntries.cursorMcp;
    }
    const ownsCodexMarketplace = manifest.managedEntries?.codexMarketplace === true
      || (manifest.managedEntries?.codexMarketplace === undefined && toRemove.includes(codexPluginManifestPath));
    if (input.agents.includes('codex') && ownsCodexMarketplace) {
      stage(await planCodexMarketplaceRemoval(root, templateRoot));
      if (manifest.managedEntries) delete manifest.managedEntries.codexMarketplace;
    }

    return applyRemoval(root, manifest, manifestBefore, toRemove, configEdits);
  }

  async function prune(input: { root: string }): Promise<ProjectAgentRemoveResult> {
    const root = resolve(input.root);
    const manifestBefore = await readOptionalFile(root, manifestRelativePath);
    const manifest = parseManifest(manifestBefore);
    const activeAgents = agentNames.filter((agent) => Object.values(manifest.files).some((record) => record.agent === agent));
    const activeDomainSkills = resolveDomainSkills(undefined, manifest);
    const expectedPaths = new Set(outputFiles(templateRoot, activeAgents, activeDomainSkills).map((file) => file.destination));
    const stalePaths = Object.keys(manifest.files).filter((path) => !expectedPaths.has(path));

    return applyRemoval(root, manifest, manifestBefore, stalePaths);
  }

  return { sync, inspect, remove, prune };
}
