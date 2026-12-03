import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DomainError } from '../domain/errors.js';
import { claudePreToolUseHookCommand, claudePreToolUseMatcher } from '../integrations/agent-guard.js';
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
      source: name === 'technical-design' ? `design/${reference}` : `${sourceRoot}/references/${reference}`,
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

function parseManifest(raw: string | undefined): AgentInstallManifest {
  if (!raw) return { version: 1, files: {} };
  try {
    const value = JSON.parse(raw) as AgentInstallManifest;
    if (value.version !== 1 || typeof value.files !== 'object' || value.files === null || Array.isArray(value.files)) {
      throw new Error('schema');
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
      for (const key of ['mcp', 'cursorMcp', 'claudeGuardHook', 'codexMarketplace'] as const) {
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
  return JSON.stringify(left) === JSON.stringify(right);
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

async function removeManagedMcpServer(root: string, relativePath: string): Promise<void> {
  const existing = await readOptionalFile(root, relativePath);
  if (!existing) return;
  let config: Record<string, unknown>;
  try {
    config = parseJsonObject(existing, 'MCP_CONFIG_INVALID', `Project ${relativePath}`);
  } catch {
    return;
  }
  const servers = config.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return;
  const record = { ...(servers as Record<string, unknown>) };
  if (!sameJson(record['team-sdd'], teamSddMcpServer)) return;
  delete record['team-sdd'];
  await writeFile(join(root, relativePath), `${JSON.stringify({ ...config, mcpServers: record }, null, 2)}\n`, 'utf8');
}

async function removeClaudeGuardHook(root: string): Promise<void> {
  const existing = await readOptionalFile(root, claudeSettingsRelativePath);
  if (!existing) return;
  let settings: Record<string, unknown>;
  try {
    settings = parseJsonObject(existing, 'CLAUDE_SETTINGS_INVALID', 'Project .claude/settings.json');
  } catch {
    return;
  }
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
    const remainingHooks = rec.hooks.filter((h) => !sameJson(h, teamSddClaudeGuardHookEntry));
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
  await writeFile(join(root, claudeSettingsRelativePath), `${JSON.stringify({ ...settings, hooks: hooksRecord }, null, 2)}\n`, 'utf8');
}

async function removeCodexMarketplacePlugin(root: string, templateRoot: string): Promise<void> {
  const marketplacePath = '.agents/plugins/marketplace.json';
  const existing = await readOptionalFile(root, marketplacePath);
  if (!existing) return;
  let marketplace: Record<string, unknown>;
  let desiredPlugin: unknown;
  try {
    marketplace = parseJsonObject(existing, 'CODEX_MARKETPLACE_INVALID', 'Codex marketplace');
    const templateMarketplace = parseJsonObject(
      await readFile(join(templateRoot, 'codex/plugins/marketplace.json'), 'utf8'),
      'CODEX_MARKETPLACE_INVALID',
      'Template Codex marketplace',
    );
    desiredPlugin = Array.isArray(templateMarketplace.plugins) ? templateMarketplace.plugins[0] : undefined;
  } catch {
    return;
  }
  if (!Array.isArray(marketplace.plugins)) return;
  const filtered = marketplace.plugins.filter((plugin) => !(
    (desiredPlugin !== undefined && sameJson(plugin, desiredPlugin))
    || isLegacyTeamSddMarketplacePlugin(plugin)
  ));
  if (filtered.length === marketplace.plugins.length) return;
  await writeFile(join(root, marketplacePath), `${JSON.stringify({ ...marketplace, plugins: filtered }, null, 2)}\n`, 'utf8');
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
    return findings;
  }

  async function sync(input: { root: string; agents: AgentSelection; domainSkills?: DomainSkillSelection }): Promise<ProjectAgentSyncResult> {
    const root = resolve(input.root);
    const manifest = parseManifest(await readOptionalFile(root, manifestRelativePath));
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
      await ensureSafeFileParent(root, file.destination);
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
    if (input.agents.includes('claude') || input.agents.includes('codebuddy')) {
      await ensureSafeFileParent(root, mcpRelativePath);
      const existing = await readOptionalFile(root, mcpRelativePath);
      if (!existing) {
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
    if (input.agents.includes('cursor')) {
      await ensureSafeFileParent(root, cursorMcpRelativePath);
      const existing = await readOptionalFile(root, cursorMcpRelativePath);
      if (!existing) {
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
    if (input.agents.includes('claude')) {
      await ensureSafeFileParent(root, claudeSettingsRelativePath);
      const existing = await readOptionalFile(root, claudeSettingsRelativePath);
      if (!existing) {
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
        if (!hasTeamSddClaudeGuardHook(settings)) {
          const existingPreToolUse = Array.isArray(preToolUse) ? preToolUse : [];
          claudeSettingsContent = `${JSON.stringify({
            ...settings,
            hooks: {
              ...hooksRecord,
              PreToolUse: [...existingPreToolUse, teamSddClaudeGuardHook],
            },
          }, null, 2)}\n`;
        }
      }
    }

    let marketplaceContent: string | undefined;
    if (input.agents.includes('codex')) {
      const marketplacePath = '.agents/plugins/marketplace.json';
      await ensureSafeFileParent(root, marketplacePath);
      const templateMarketplace = parseJsonObject(await readFile(join(templateRoot, 'codex/plugins/marketplace.json'), 'utf8'), 'CODEX_MARKETPLACE_INVALID', 'Template Codex marketplace');
      const desiredPlugin = (templateMarketplace.plugins as unknown[])[0];
      const existing = await readOptionalFile(root, marketplacePath);
      if (!existing) {
        marketplaceContent = `${JSON.stringify(templateMarketplace, null, 2)}\n`;
      } else {
        const marketplace = parseJsonObject(existing, 'CODEX_MARKETPLACE_INVALID', 'Codex marketplace');
        if (!Array.isArray(marketplace.plugins)) throw new DomainError('CODEX_MARKETPLACE_INVALID', 'Codex marketplace plugins must be an array.');
        const matches = marketplace.plugins.filter((plugin) => typeof plugin === 'object' && plugin !== null && (plugin as { name?: unknown }).name === 'team-sdd');
        if (matches.length > 0 && !sameJson(matches[0], desiredPlugin)) {
          if (!isLegacyTeamSddMarketplacePlugin(matches[0])) {
            throw new DomainError('CODEX_MARKETPLACE_CONFLICT', 'Codex marketplace already defines a different team-sdd plugin.');
          }
          marketplaceContent = `${JSON.stringify({
            ...marketplace,
            plugins: marketplace.plugins.map((plugin) => plugin === matches[0] ? desiredPlugin : plugin),
          }, null, 2)}\n`;
        }
        if (matches.length === 0) marketplaceContent = `${JSON.stringify({ ...marketplace, plugins: [...marketplace.plugins, desiredPlugin] }, null, 2)}\n`;
      }
    }

    for (const { file, content } of sources) {
      const current = await readOptionalFile(root, file.destination);
      if (current === content) {
        manifest.files[file.destination] = { sha256: digest(content), agent: file.agent };
        continue;
      }
      await writeFile(join(root, file.destination), content, 'utf8');
      manifest.files[file.destination] = { sha256: digest(content), agent: file.agent };
      installed.push(file.destination);
    }
    if (mcpContent) {
      await writeFile(join(root, mcpRelativePath), mcpContent, 'utf8');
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
      await writeFile(join(root, cursorMcpRelativePath), cursorMcpContent, 'utf8');
      manifest.managedEntries = { ...manifest.managedEntries, cursorMcp: true };
    }
    if (claudeSettingsContent) {
      await writeFile(join(root, claudeSettingsRelativePath), claudeSettingsContent, 'utf8');
      manifest.managedEntries = { ...manifest.managedEntries, claudeGuardHook: true };
    }
    if (marketplaceContent) {
      await writeFile(join(root, '.agents/plugins/marketplace.json'), marketplaceContent, 'utf8');
      manifest.managedEntries = { ...manifest.managedEntries, codexMarketplace: true };
    } else if (input.agents.includes('codex') && manifest.managedEntries?.codexMarketplace === undefined) {
      manifest.managedEntries = {
        ...manifest.managedEntries,
        // An absent Codex flag is legacy only if Codex files existed before this sync.
        codexMarketplace: hadManagedCodexPluginBeforeSync,
      };
    }

    manifest.domainSkills = domainSkills;
    await ensureSafeFileParent(root, manifestRelativePath);
    await writeFile(join(root, manifestRelativePath), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return { installed, unchanged, warnings: [] };
  }

  async function removePaths(root: string, manifest: AgentInstallManifest, targets: readonly string[]): Promise<ProjectAgentRemoveResult> {
    const removed: string[] = [];
    const skipped: string[] = [];

    for (const target of targets) {
      const record = manifest.files[target];
      if (!record) continue;
      const current = await readOptionalFile(root, target);
      if (current === undefined) continue;
      if (digest(current) !== record.sha256) {
        throw new DomainError('AGENT_FILE_CONFLICT', `Refusing to remove user-modified Agent file: ${target}`);
      }
    }

    for (const target of targets) {
      const record = manifest.files[target];
      if (!record) continue;
      const current = await readOptionalFile(root, target);
      if (current !== undefined) {
        await unlink(join(root, target));
        await removeEmptyManagedAncestors(root, target);
        removed.push(target);
      } else {
        skipped.push(target);
      }
      delete manifest.files[target];
    }

    return { removed, skipped };
  }

  async function remove(input: { root: string; agents: AgentSelection }): Promise<ProjectAgentRemoveResult> {
    const root = resolve(input.root);
    const manifest = parseManifest(await readOptionalFile(root, manifestRelativePath));
    const toRemove = Object.entries(manifest.files)
      .filter(([, record]) => record.agent !== 'shared' && input.agents.includes(record.agent))
      .map(([path]) => path);
    const removedMcpAgent = toRemove.some((path) => {
      const agent = manifest.files[path]?.agent;
      return agent === 'claude' || agent === 'codebuddy';
    });

    const result = await removePaths(root, manifest, toRemove);

    const remainingAgents = new Set<AgentName>();
    for (const record of Object.values(manifest.files)) {
      if (record.agent !== 'shared') remainingAgents.add(record.agent);
    }

    if (input.agents.includes('claude') && manifest.managedEntries?.claudeGuardHook) {
      await removeClaudeGuardHook(root);
      delete manifest.managedEntries.claudeGuardHook;
    }
    const ownsMcp = manifest.managedEntries?.mcp === true
      || (manifest.managedEntries?.mcp === undefined && removedMcpAgent);
    if ((input.agents.includes('claude') || input.agents.includes('codebuddy'))
      && !remainingAgents.has('claude') && !remainingAgents.has('codebuddy')
      && ownsMcp) {
      await removeManagedMcpServer(root, mcpRelativePath);
      if (manifest.managedEntries) delete manifest.managedEntries.mcp;
    }
    if (input.agents.includes('cursor') && manifest.managedEntries?.cursorMcp) {
      await removeManagedMcpServer(root, cursorMcpRelativePath);
      delete manifest.managedEntries.cursorMcp;
    }
    const ownsCodexMarketplace = manifest.managedEntries?.codexMarketplace === true
      || (manifest.managedEntries?.codexMarketplace === undefined && toRemove.includes(codexPluginManifestPath));
    if (input.agents.includes('codex') && ownsCodexMarketplace) {
      await removeCodexMarketplacePlugin(root, templateRoot);
      if (manifest.managedEntries) delete manifest.managedEntries.codexMarketplace;
    }

    if (await readOptionalFile(root, manifestRelativePath) !== undefined) {
      await ensureSafeFileParent(root, manifestRelativePath);
      await writeFile(join(root, manifestRelativePath), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    }

    return result;
  }

  async function prune(input: { root: string }): Promise<ProjectAgentRemoveResult> {
    const root = resolve(input.root);
    const manifest = parseManifest(await readOptionalFile(root, manifestRelativePath));
    const activeAgents = agentNames.filter((agent) => Object.values(manifest.files).some((record) => record.agent === agent));
    const activeDomainSkills = resolveDomainSkills(undefined, manifest);
    const expectedPaths = new Set(outputFiles(templateRoot, activeAgents, activeDomainSkills).map((file) => file.destination));
    const stalePaths = Object.keys(manifest.files).filter((path) => !expectedPaths.has(path));

    const result = await removePaths(root, manifest, stalePaths);

    if (stalePaths.length > 0 && await readOptionalFile(root, manifestRelativePath) !== undefined) {
      await ensureSafeFileParent(root, manifestRelativePath);
      await writeFile(join(root, manifestRelativePath), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    }

    return result;
  }

  return { sync, inspect, remove, prune };
}
