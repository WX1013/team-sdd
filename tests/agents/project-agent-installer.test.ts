import { createHash } from 'node:crypto';
import { access, appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as atomicWrite from '../../src/storage/atomic-write.js';
import { createProjectAgentInstaller, parseAgentSelection, parseSkillSelection } from '../../src/agents/index.js';
import { claudePreToolUseHookCommand, legacyClaudePreToolUseHookCommand } from '../../src/integrations/agent-guard.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-agent-installer-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('project Agent installer', () => {
  it('parses all, a single Agent, and an ordered comma-separated subset', () => {
    expect(parseAgentSelection('all')).toEqual(['claude', 'codex', 'codebuddy', 'cursor']);
    expect(parseAgentSelection('codex,codebuddy')).toEqual(['codex', 'codebuddy']);
    expect(() => parseAgentSelection('claude,unknown')).toThrow('Unknown Agent');
    expect(() => parseAgentSelection('all,claude')).toThrow('all cannot be combined');
  });

  it('installs selected files and merges team-sdd without losing an existing MCP server', async () => {
    const root = await createRoot();
    await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { existing: { command: 'keep' } } }));
    const installer = createProjectAgentInstaller();

    const result = await installer.sync({ root, agents: ['claude', 'codebuddy'] });
    const mcp = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8'));

    expect(result.installed).toContain('.claude/commands/sdd/new.md');
    expect(result.installed).toContain('.codebuddy/commands/sdd/new.md');
    expect(mcp.mcpServers).toMatchObject({
      existing: { command: 'keep' },
      'team-sdd': {
        type: 'stdio',
        command: 'node',
        args: ['node_modules/@zbp/sdd/dist/mcp-server.js'],
      },
    });
  });

  it('ships the approval-before-submission and artifact-link guidance without installing a host adapter', async () => {
    const root = await createRoot();
    await createProjectAgentInstaller().sync({ root, agents: [] });
    const shared = join(root, '.agents/skills');
    const guide = await readFile(join(shared, 'team-sdd/SKILL.md'), 'utf8');
    expect(guide).toContain('先澄清并定稿 → 审批当前版本 → 提交推进');
    expect(guide).toContain('`approvalsCurrent`');
    expect(guide).toContain('每个汇报的产物都始终显示可复制的项目相对路径');
    expect(guide).toContain('[需求草案](sdd/deliveries/DLV-001/requirement.md) — `sdd/deliveries/DLV-001/requirement.md`');
    expect(guide).toContain('文件未生成时，标注“预期路径”并展示相对路径，不加链接');
    for (const name of ['requirement', 'technical-design']) {
      const skill = await readFile(join(shared, name, 'SKILL.md'), 'utf8');
      expect(skill).toContain('先审批，再提交推进');
    }
  });

  it('preserves an unmanaged shared Skill even if the file is empty', async () => {
    const root = await createRoot();
    const directory = join(root, '.agents/skills/team-sdd');
    await mkdir(directory, { recursive: true });
    const path = join(directory, 'SKILL.md');
    await writeFile(path, '');
    await expect(createProjectAgentInstaller().sync({ root, agents: [] })).rejects.toMatchObject({ code: 'AGENT_FILE_CONFLICT' });
    await expect(readFile(path, 'utf8')).resolves.toBe('');
  });

  it('is idempotent but rejects a user change to a formerly managed command', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['claude'] });

    await expect(installer.sync({ root, agents: ['claude'] })).resolves.toMatchObject({
      unchanged: expect.arrayContaining(['.claude/commands/sdd/new.md']),
    });

    await appendFile(join(root, '.claude/commands/sdd/new.md'), '\nuser edit');
    await expect(installer.sync({ root, agents: ['claude'] })).rejects.toMatchObject({ code: 'AGENT_FILE_CONFLICT' });
  });

  it('rejects symlinked managed paths and a conflicting team-sdd MCP entry', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    const installer = createProjectAgentInstaller();
    await symlink(outside, join(root, '.claude'), process.platform === 'win32' ? 'junction' : 'dir');

    await expect(installer.sync({ root, agents: ['claude'] })).rejects.toMatchObject({ code: 'AGENT_PATH_UNSAFE' });
    await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { 'team-sdd': { command: 'other' } } }));
    await expect(installer.sync({ root, agents: ['codebuddy'] })).rejects.toMatchObject({ code: 'MCP_SERVER_CONFLICT' });
  });

  it('adds the Codex plugin without replacing an existing marketplace entry', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    const result = await installer.sync({ root, agents: ['codex'] });
    const marketplace = JSON.parse(await readFile(join(root, '.agents/plugins/marketplace.json'), 'utf8'));

    expect(result.installed).toContain('.agents/plugins/team-sdd/.codex-plugin/plugin.json');
    const designSkill = '.agents/plugins/team-sdd/skills/technical-design';
    expect(await readFile(join(root, designSkill, 'SKILL.md'), 'utf8')).toContain('references/technical-design.md');
    expect(await readFile(join(root, designSkill, 'references/technical-design.md'), 'utf8')).toContain('模块功能设计');
    expect(marketplace.plugins).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: 'team-sdd',
        source: { source: 'local', path: './.agents/plugins/team-sdd' },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Productivity',
      }),
    ]));
  });

  it('migrates only the previous Team SDD marketplace entry to the current Codex layout', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['codex'] });
    await writeFile(join(root, '.agents/plugins/marketplace.json'), `${JSON.stringify({
      name: 'team-sdd-project',
      plugins: [{
        name: 'team-sdd',
        source: './plugins/team-sdd',
        description: 'Project-local Team SDD workflow commands.',
        version: '0.1.1',
      }],
    }, null, 2)}\n`);

    await expect(installer.sync({ root, agents: ['codex'] })).resolves.toEqual(expect.objectContaining({ warnings: [] }));
    const marketplace = JSON.parse(await readFile(join(root, '.agents/plugins/marketplace.json'), 'utf8'));
    expect(marketplace.plugins).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: { source: 'local', path: './.agents/plugins/team-sdd' } }),
    ]));
  });

  it('installs Codex integration Skills with their linked references', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['codex'] });
    const skills = join(root, '.agents/plugins/team-sdd/skills');
    const next = await readFile(join(skills, 'sdd-next/SKILL.md'), 'utf8');
    const integrationSkills = [
      ['zbp-aio-integration', ['boot-contract.md', 'iframe-contract.md', 'verification.md']],
      ['zbp-message-integration', ['send-contract.md', 'verification.md']],
    ] as const;

    for (const [name, references] of integrationSkills) {
      expect(next).toContain('.agents/skills/team-sdd/SKILL.md');
      const sharedGuide = await readFile(join(root, '.agents/skills/team-sdd/SKILL.md'), 'utf8');
      expect(sharedGuide).toContain(`(../${name}/SKILL.md)`);
      const skill = await readFile(join(skills, name, 'SKILL.md'), 'utf8');
      await expect(readFile(join(root, '.agents/skills', name, 'SKILL.md'), 'utf8')).resolves.toBe(skill);
      for (const reference of references) {
        expect(skill).toContain(`(references/${reference})`);
        const source = await readFile(join('plugins/team-sdd/skills', name, 'references', reference), 'utf8');
        await expect(readFile(join(skills, name, 'references', reference), 'utf8')).resolves.toBe(source);
      }
    }
  });

  it('merges the Claude PreToolUse guard hook into .claude/settings.json without losing user hooks', async () => {
    const root = await createRoot();
    await mkdir(join(root, '.claude'), { recursive: true });
    await writeFile(join(root, '.claude/settings.json'), JSON.stringify({
      permissions: { allow: ['Read'] },
      hooks: {
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] },
        ],
      },
    }, null, 2));
    const installer = createProjectAgentInstaller();

    await installer.sync({ root, agents: ['claude'] });
    await installer.sync({ root, agents: ['claude'] });

    const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as {
      permissions?: { allow?: string[] };
      hooks?: { PreToolUse?: Array<{ matcher?: string; hooks?: Array<{ type?: string; command?: string }> }> };
    };
    expect(settings.permissions).toEqual({
      allow: ['Read'], ask: ['mcp__team-sdd__sdd_approve', 'mcp__team-sdd__sdd_decide_design'],
    });
    expect(settings.hooks?.PreToolUse).toHaveLength(2);
    expect(settings.hooks?.PreToolUse).toEqual(expect.arrayContaining([
      expect.objectContaining({ matcher: 'Bash' }),
      expect.objectContaining({
        matcher: 'Edit|Write|MultiEdit|NotebookEdit',
        hooks: [expect.objectContaining({
          type: 'command',
          command: claudePreToolUseHookCommand,
        })],
      }),
    ]));
  });

  it.each(['claude', 'codebuddy'] as const)('removes only the approval rules the installer added for %s', async (agent) => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    const path = join(root, `.${agent}/settings.json`);
    await mkdir(join(root, `.${agent}`));
    const existing = { allow: ['Read'], deny: ['WebFetch'], ask: ['Edit', 'mcp__team-sdd__sdd_approve'] };
    await writeFile(path, JSON.stringify({ permissions: existing }));
    await installer.sync({ root, agents: [agent] });
    const synced = await readFile(path, 'utf8');
    expect(JSON.parse(synced).permissions.ask).toEqual([...existing.ask, 'mcp__team-sdd__sdd_decide_design']);
    await installer.sync({ root, agents: [agent] });
    expect(await readFile(path, 'utf8')).toBe(synced);
    await installer.remove({ root, agents: [agent] });
    expect(JSON.parse(await readFile(path, 'utf8')).permissions).toEqual(existing);
  });

  it('migrates the exact managed legacy Claude Hook while retaining adjacent user hooks', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['claude'] });
    const path = join(root, '.claude/settings.json');
    const manifestPath = join(root, '.sdd/runtime/agent-installations.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    delete manifest.managedEntries.claudeGuardHookPortable;
    await writeFile(manifestPath, JSON.stringify(manifest));
    const userHook = { type: 'command', command: 'echo keep' };
    const matcher = 'Edit|Write|MultiEdit|NotebookEdit';
    await writeFile(path, JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [
      userHook, { command: legacyClaudePreToolUseHookCommand, type: 'command' },
    ] }] } }));
    await installer.sync({ root, agents: ['claude'] });
    expect(JSON.parse(await readFile(path, 'utf8')).hooks.PreToolUse).toEqual([
      { matcher, hooks: [userHook, { type: 'command', command: claudePreToolUseHookCommand }] },
    ]);
  });

  it('does not create adapter directories when configuration preflight fails', async () => {
    const root = await createRoot();
    await writeFile(join(root, '.mcp.json'), '');
    const installer = createProjectAgentInstaller();
    await expect(installer.sync({ root, agents: ['claude', 'cursor'] })).rejects.toMatchObject({ code: 'MCP_CONFIG_INVALID' });
    for (const directory of ['.sdd', '.agents', '.claude', '.cursor']) {
      await expect(access(join(root, directory))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    await expect(readFile(join(root, '.mcp.json'), 'utf8')).resolves.toBe('');
  });

  it('rolls back newly installed files when a late sync write fails', async () => {
    const root = await createRoot();
    const before = JSON.stringify({ mcpServers: { user: { command: 'keep' } } });
    await writeFile(join(root, '.mcp.json'), before);
    const replace = vi.spyOn(atomicWrite, 'replaceTextFile').mockRejectedValueOnce(new Error('fixture write failure'));
    try {
      await expect(createProjectAgentInstaller().sync({ root, agents: ['claude'] })).rejects.toThrow('fixture write failure');
      await expect(readFile(join(root, '.mcp.json'), 'utf8')).resolves.toBe(before);
      await expect(access(join(root, '.claude/commands/sdd/next.md'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(access(join(root, '.sdd/runtime/agent-installations.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      replace.mockRestore();
    }
  });

  it('compares reordered marketplace entries structurally and detects missing entries', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['codex'] });
    const path = '.agents/plugins/marketplace.json';
    const marketplace = JSON.parse(await readFile(join(root, path), 'utf8'));
    marketplace.plugins[0] = Object.fromEntries(Object.entries(marketplace.plugins[0]).reverse());
    await writeFile(join(root, path), JSON.stringify(marketplace));
    await installer.sync({ root, agents: ['codex'] });
    await expect(installer.inspect({ root, agents: ['codex'] })).resolves.toContainEqual({ path, status: 'present' });
    await writeFile(join(root, path), JSON.stringify({ ...marketplace, plugins: [] }));
    await expect(installer.inspect({ root, agents: ['codex'] })).resolves.toContainEqual({ path, status: 'missing' });
  });

  it('supports installing only core Skills or a subset of domain integration Skills', async () => {
    expect(parseSkillSelection('all')).toEqual(['zbp-aio-integration', 'zbp-message-integration']);
    expect(parseSkillSelection('core')).toEqual([]);
    expect(parseSkillSelection('none')).toEqual([]);
    expect(parseSkillSelection('zbp-aio-integration')).toEqual(['zbp-aio-integration']);
    expect(() => parseSkillSelection('unknown-skill')).toThrow('Unknown domain Skill');
    expect(() => parseSkillSelection('core,zbp-aio-integration')).toThrow('core/none cannot be combined');

    const root = await createRoot();
    const installer = createProjectAgentInstaller();

    await installer.sync({ root, agents: ['codex'], domainSkills: [] });
    await expect(readFile(join(root, '.agents/skills/team-sdd/SKILL.md'), 'utf8')).resolves.toContain('Team SDD');
    await expect(access(join(root, '.agents/skills/zbp-aio-integration/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(join(root, '.agents/skills/zbp-message-integration/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(join(root, '.agents/plugins/team-sdd/skills/zbp-aio-integration/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });

    // Resyncing and inspecting without explicit domainSkills preserves the recorded core-only selection.
    await installer.sync({ root, agents: ['codex'] });
    await expect(access(join(root, '.agents/skills/zbp-aio-integration/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    const inspections = await installer.inspect({ root, agents: ['codex'] });
    expect(inspections.every((item) => item.status === 'present')).toBe(true);
    expect(inspections.some((item) => item.path.includes('zbp-aio-integration'))).toBe(false);
  });

  it('installs the Cursor adapter and merges .cursor/mcp.json without losing existing servers', async () => {
    const root = await createRoot();
    await mkdir(join(root, '.cursor'), { recursive: true });
    await writeFile(join(root, '.cursor/mcp.json'), JSON.stringify({ mcpServers: { existing: { command: 'keep' } } }, null, 2));
    const installer = createProjectAgentInstaller();

    const result = await installer.sync({ root, agents: ['cursor'] });
    const cursorMcp = JSON.parse(await readFile(join(root, '.cursor/mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };

    expect(result.installed).toContain('.cursor/rules/team-sdd.mdc');
    await expect(readFile(join(root, '.cursor/rules/team-sdd.mdc'), 'utf8')).resolves.toContain('.agents/skills/team-sdd/SKILL.md');
    expect(cursorMcp.mcpServers).toMatchObject({
      existing: { command: 'keep' },
      'team-sdd': {
        type: 'stdio',
        command: 'node',
        args: ['node_modules/@zbp/sdd/dist/mcp-server.js'],
      },
    });
  });

  it('removes a selected Agent adapter safely while preserving user entries and refusing user-modified files', async () => {
    const root = await createRoot();
    await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { existing: { command: 'keep' } } }, null, 2));
    await mkdir(join(root, '.claude'), { recursive: true });
    await writeFile(join(root, '.claude/settings.json'), JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] }] },
    }, null, 2));
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['claude', 'cursor'] });

    // Refuse removal if user modified a managed file
    await appendFile(join(root, '.claude/commands/sdd/new.md'), '\n# user edit\n');
    await expect(installer.remove({ root, agents: ['claude'] })).rejects.toMatchObject({ code: 'AGENT_FILE_CONFLICT' });

    // Remove untouched cursor adapter safely
    const removedCursor = await installer.remove({ root, agents: ['cursor'] });
    expect(removedCursor.removed).toContain('.cursor/rules/team-sdd.mdc');
    await expect(access(join(root, '.cursor/rules/team-sdd.mdc'))).rejects.toMatchObject({ code: 'ENOENT' });
    const cursorMcp = JSON.parse(await readFile(join(root, '.cursor/mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
    expect(cursorMcp.mcpServers['team-sdd']).toBeUndefined();

    // Restore claude file and remove claude cleanly while keeping existing user MCP + user PreToolUse hook
    const freshRoot = await createRoot();
    await writeFile(join(freshRoot, '.mcp.json'), JSON.stringify({ mcpServers: { existing: { command: 'keep' } } }, null, 2));
    await mkdir(join(freshRoot, '.claude'), { recursive: true });
    await writeFile(join(freshRoot, '.claude/settings.json'), JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] }] },
    }, null, 2));
    await installer.sync({ root: freshRoot, agents: ['claude'] });
    const removedClaude = await installer.remove({ root: freshRoot, agents: ['claude'] });
    expect(removedClaude.removed).toContain('.claude/commands/sdd/new.md');
    const mcp = JSON.parse(await readFile(join(freshRoot, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> };
    expect(mcp.mcpServers).toEqual({ existing: { command: 'keep' } });
    const settings = JSON.parse(await readFile(join(freshRoot, '.claude/settings.json'), 'utf8')) as {
      hooks?: { PreToolUse?: Array<{ matcher?: string }> };
    };
    expect(settings.hooks?.PreToolUse).toHaveLength(1);
    expect(settings.hooks?.PreToolUse?.[0]?.matcher).toBe('Bash');
  });

  it('leaves the installation intact when a managed config is temporarily invalid', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['claude'] });
    const paths = ['.claude/commands/sdd/new.md', '.claude/settings.json', '.sdd/runtime/agent-installations.json'];
    const snapshot = () => Promise.all(paths.map((path) => readFile(join(root, path), 'utf8')));
    const before = await snapshot();
    await writeFile(join(root, '.mcp.json'), '{');
    await expect(installer.remove({ root, agents: ['claude'] })).rejects.toMatchObject({ code: 'MCP_CONFIG_INVALID' });
    await expect(snapshot()).resolves.toEqual(before);
    await expect(readFile(join(root, '.mcp.json'), 'utf8')).resolves.toBe('{');
  });

  it('preserves user hooks sharing the same Claude matcher group and custom Codex plugins named team-sdd on remove', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await mkdir(join(root, '.claude'), { recursive: true });
    await writeFile(join(root, '.claude/settings.json'), JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: 'Edit|Write|MultiEdit|NotebookEdit',
            hooks: [
              { type: 'command', command: 'echo user-same-matcher-hook' },
            ],
          },
        ],
      },
    }, null, 2));
    await installer.sync({ root, agents: ['claude'] });
    // Simulate a user adding another hook into the same matcher entry created by Team SDD.
    const mergedSettings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ type: string; command: string }> }> };
    };
    const teamEntry = mergedSettings.hooks.PreToolUse.find((e) => e.hooks.some((h) => h.command.includes('guard-hook')));
    teamEntry?.hooks.push({ type: 'command', command: 'echo second-user-hook' });
    await writeFile(join(root, '.claude/settings.json'), JSON.stringify(mergedSettings, null, 2));
    await installer.remove({ root, agents: ['claude'] });

    const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as {
      hooks?: { PreToolUse?: Array<{ matcher?: string; hooks?: Array<{ command?: string }> }> };
    };
    expect(settings.hooks?.PreToolUse).toHaveLength(2);
    expect(settings.hooks?.PreToolUse?.flatMap((e) => e.hooks ?? [])).toEqual([
      { type: 'command', command: 'echo user-same-matcher-hook' },
      { type: 'command', command: 'echo second-user-hook' },
    ]);

    // Pre-existing unowned MCP / hook config must NOT be deleted on remove.
    const preOwnedRoot = await createRoot();
    await writeFile(join(preOwnedRoot, '.mcp.json'), JSON.stringify({
      mcpServers: {
        'team-sdd': {
          type: 'stdio',
          command: 'node',
          args: ['node_modules/@zbp/sdd/dist/mcp-server.js'],
        },
      },
    }, null, 2));
    await mkdir(join(preOwnedRoot, '.claude'), { recursive: true });
    await writeFile(join(preOwnedRoot, '.claude/settings.json'), JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: 'Edit|Write|MultiEdit|NotebookEdit',
            hooks: [
              { type: 'command', command: 'node "${CLAUDE_PROJECT_DIR:-.}/node_modules/@zbp/sdd/dist/cli.js" guard-hook' },
            ],
          },
        ],
      },
    }, null, 2));
    await installer.sync({ root: preOwnedRoot, agents: ['claude'] });
    await installer.remove({ root: preOwnedRoot, agents: ['claude'] });
    const preservedMcp = JSON.parse(await readFile(join(preOwnedRoot, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(preservedMcp.mcpServers['team-sdd']).toBeDefined();
    const preservedSettings = JSON.parse(await readFile(join(preOwnedRoot, '.claude/settings.json'), 'utf8')) as {
      hooks: { PreToolUse: unknown[] };
    };
    expect(preservedSettings.hooks.PreToolUse).toHaveLength(1);

    const codexRoot = await createRoot();
    await installer.sync({ root: codexRoot, agents: ['codex'] });
    const customPlugin = {
      name: 'team-sdd',
      source: { source: 'local', path: './custom/team-sdd' },
      category: 'Custom',
    };
    await writeFile(join(codexRoot, '.agents/plugins/marketplace.json'), `${JSON.stringify({
      name: 'custom-marketplace',
      plugins: [customPlugin],
    }, null, 2)}\n`);
    await installer.remove({ root: codexRoot, agents: ['codex'] });

    const marketplace = JSON.parse(await readFile(join(codexRoot, '.agents/plugins/marketplace.json'), 'utf8')) as {
      plugins: unknown[];
    };
    expect(marketplace.plugins).toEqual([customPlugin]);

    // Legacy v0.1.x manifest (without managedEntries) still removes its own dangling Codex plugin registration on remove.
    const legacyCodexRoot = await createRoot();
    await installer.sync({ root: legacyCodexRoot, agents: ['codex'] });
    const manifestPath = join(legacyCodexRoot, '.sdd/runtime/agent-installations.json');
    const legacyManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    delete legacyManifest.managedEntries;
    await writeFile(manifestPath, `${JSON.stringify(legacyManifest, null, 2)}\n`);
    await installer.remove({ root: legacyCodexRoot, agents: ['codex'] });
    const cleanedMarketplace = JSON.parse(await readFile(join(legacyCodexRoot, '.agents/plugins/marketplace.json'), 'utf8')) as {
      plugins: unknown[];
    };
    expect(cleanedMarketplace.plugins).toEqual([]);

    // Pre-existing user Codex marketplace entry (even matching desiredPlugin) must NOT be claimed or deleted on remove.
    const preRegisteredCodexRoot = await createRoot();
    await mkdir(join(preRegisteredCodexRoot, '.agents/plugins'), { recursive: true });
    const templateMarketplace = JSON.parse(await readFile('templates/codex/plugins/marketplace.json', 'utf8')) as {
      name: string;
      plugins: unknown[];
    };
    await writeFile(join(preRegisteredCodexRoot, '.agents/plugins/marketplace.json'), `${JSON.stringify(templateMarketplace, null, 2)}\n`);
    await installer.sync({ root: preRegisteredCodexRoot, agents: ['codex'] });
    await installer.remove({ root: preRegisteredCodexRoot, agents: ['codex'] });
    const preservedCodexMarketplace = JSON.parse(await readFile(join(preRegisteredCodexRoot, '.agents/plugins/marketplace.json'), 'utf8')) as {
      plugins: unknown[];
    };
    expect(preservedCodexMarketplace.plugins).toEqual(templateMarketplace.plugins);

    // User-modified Claude Guard hook object (e.g. custom timeout) must NOT be deleted on remove.
    const customizedClaudeRoot = await createRoot();
    await installer.sync({ root: customizedClaudeRoot, agents: ['claude'] });
    const claudeSettingsPath = join(customizedClaudeRoot, '.claude/settings.json');
    const claudeSettings = JSON.parse(await readFile(claudeSettingsPath, 'utf8')) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<Record<string, unknown>> }> };
    };
    claudeSettings.hooks.PreToolUse[0]!.hooks[0]!.timeout = 5000;
    await writeFile(claudeSettingsPath, `${JSON.stringify(claudeSettings, null, 2)}\n`);
    await installer.remove({ root: customizedClaudeRoot, agents: ['claude'] });
    const afterCustomizedRemove = JSON.parse(await readFile(claudeSettingsPath, 'utf8')) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<Record<string, unknown>> }> };
    };
    expect(afterCustomizedRemove.hooks.PreToolUse[0]?.hooks[0]).toMatchObject({ timeout: 5000 });
  });

  it.each([false, true])('migrates legacy Codex ownership after upgrading Claude (resync Codex: %s)', async (resyncCodex) => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['codex'] });
    const path = join(root, '.sdd/runtime/agent-installations.json');
    const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    delete manifest.managedEntries;
    await writeFile(path, JSON.stringify(manifest));

    await installer.sync({ root, agents: ['claude'] });
    if (resyncCodex) await installer.sync({ root, agents: ['codex'] });
    await installer.remove({ root, agents: ['codex'] });

    const marketplace = JSON.parse(await readFile(join(root, '.agents/plugins/marketplace.json'), 'utf8'));
    expect(marketplace.plugins).toEqual([]);
    await expect(access(join(root, '.agents/plugins/team-sdd/.codex-plugin/plugin.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.parse(await readFile(path, 'utf8')).managedEntries).toMatchObject({ claudeGuardHook: true });
  });

  it.each([false, true])('cleans up legacy v0.1.x .mcp.json when removing Claude (resynced=%s)', async (resyncClaude) => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();

    await installer.sync({ root, agents: ['claude'] });
    const manifestPath = join(root, '.sdd/runtime/agent-installations.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    delete manifest.managedEntries;
    await writeFile(manifestPath, JSON.stringify(manifest));

    if (resyncClaude) await installer.sync({ root, agents: ['claude'] });
    await installer.remove({ root, agents: ['claude'] });

    const mcp = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8'));
    expect(mcp.mcpServers['team-sdd']).toBeUndefined();
  });

  it('rejects a manifest with malformed managedEntries', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await mkdir(join(root, '.sdd/runtime'), { recursive: true });
    await writeFile(
      join(root, '.sdd/runtime/agent-installations.json'),
      JSON.stringify({ version: 1, files: {}, managedEntries: { mcp: 'yes' } }),
    );

    await expect(installer.inspect({ root, agents: ['claude'] })).rejects.toMatchObject({
      code: 'AGENT_INSTALL_MANIFEST_INVALID',
    });
  });

  it('refuses invalid installation records without deleting unrelated files', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: ['claude'] });
    const manifestPath = join(root, '.sdd/runtime/agent-installations.json');
    const before = await readFile(manifestPath, 'utf8');
    const unrelatedPath = join(root, 'notes.txt');
    const content = 'Keep these project notes';
    await writeFile(unrelatedPath, content);
    const validRecord = { agent: 'claude', sha256: createHash('sha256').update(content).digest('hex') };
    for (const [path, record] of [['notes.txt', validRecord], ['.claude/commands/sdd/new.md', null]] as const) {
      const manifest = JSON.parse(before);
      manifest.files[path] = record;
      await writeFile(manifestPath, JSON.stringify(manifest));
      await expect(installer.prune({ root })).rejects.toMatchObject({ code: 'AGENT_INSTALL_MANIFEST_INVALID' });
      await expect(installer.remove({ root, agents: ['claude'] })).rejects.toMatchObject({ code: 'AGENT_INSTALL_MANIFEST_INVALID' });
      await expect(readFile(unrelatedPath, 'utf8')).resolves.toBe(content);
    }
  });

  it('prunes stale managed domain Skill files after switching to core-only Skills', async () => {
    const root = await createRoot();
    const installer = createProjectAgentInstaller();
    await installer.sync({ root, agents: [] });
    await expect(readFile(join(root, '.agents/skills/zbp-aio-integration/SKILL.md'), 'utf8')).resolves.toContain('一站式');

    await installer.sync({ root, agents: [], domainSkills: [] });
    const pruned = await installer.prune({ root });

    expect(pruned.removed).toContain('.agents/skills/zbp-aio-integration/SKILL.md');
    expect(pruned.removed).toContain('.agents/skills/zbp-message-integration/SKILL.md');
    await expect(access(join(root, '.agents/skills/zbp-aio-integration/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(root, '.agents/skills/team-sdd/SKILL.md'), 'utf8')).resolves.toContain('Team SDD');
  });
});
