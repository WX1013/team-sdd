import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createProjectAgentInstaller, parseAgentSelection } from '../../src/agents/index.js';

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
    expect(parseAgentSelection('all')).toEqual(['claude', 'codex', 'codebuddy']);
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
});
