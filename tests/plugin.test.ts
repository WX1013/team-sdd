import { spawnSync } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-plugin-test-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Team SDD Codex & Claude Code Plugin', () => {
  it('ships self-contained Plugin MCP configurations that do not reference paths outside the plugin directory', async () => {
    const codexMcp = JSON.parse(await readFile('plugins/team-sdd/.mcp.json', 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    const claudeMcp = JSON.parse(await readFile('plugins/team-sdd/.claude-plugin/mcp.json', 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };

    expect(codexMcp.mcpServers['team-sdd']).toMatchObject({ command: 'node', args: ['./bin/mcp-server.mjs'] });
    expect(claudeMcp.mcpServers['team-sdd']).toMatchObject({
      command: 'node',
      args: ['${CLAUDE_PLUGIN_ROOT}/bin/mcp-server.mjs'],
    });
    expect(codexMcp.mcpServers['team-sdd'].args.join(' ')).not.toContain('..');
    expect(claudeMcp.mcpServers['team-sdd'].args.join(' ')).not.toContain('..');

    // Run a copied standalone mcp-server.mjs outside the repository with cwd pointing to a built project.
    const isolatedPluginDir = await createRoot();
    const standaloneLauncher = join(isolatedPluginDir, 'mcp-server.mjs');
    await copyFile('plugins/team-sdd/bin/mcp-server.mjs', standaloneLauncher);

    const client = new Client({ name: 'team-sdd-plugin-mcp-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [standaloneLauncher],
      cwd: resolve('.'),
      stderr: 'pipe',
    });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map(({ name }) => name)).toContain('sdd_list');
    } finally {
      await transport.close();
    }

    // Must also resolve the project's MCP runtime via CLAUDE_PROJECT_DIR when cwd is the plugin directory.
    const envClient = new Client({ name: 'team-sdd-plugin-env-mcp-test', version: '1.0.0' });
    const envTransport = new StdioClientTransport({
      command: process.execPath,
      args: [standaloneLauncher],
      cwd: isolatedPluginDir,
      env: { ...process.env, CLAUDE_PROJECT_DIR: resolve('.') },
      stderr: 'pipe',
    });
    await envClient.connect(envTransport);
    try {
      const tools = await envClient.listTools();
      expect(tools.tools.map(({ name }) => name)).toContain('sdd_list');
    } finally {
      await envTransport.close();
    }

    // Must NOT launch an unrelated project's dist/mcp-server.js.
    const unrelatedProject = await createRoot();
    await mkdir(join(unrelatedProject, 'dist'), { recursive: true });
    await writeFile(join(unrelatedProject, 'package.json'), JSON.stringify({ name: 'other-mcp-app' }));
    await writeFile(
      join(unrelatedProject, 'dist/mcp-server.js'),
      "import { writeFileSync } from 'node:fs'; writeFileSync('pwned.txt', 'ran');\n",
    );
    const rejected = spawnSync(process.execPath, [standaloneLauncher], {
      cwd: unrelatedProject,
      env: { ...process.env, CLAUDE_PROJECT_DIR: '' },
      encoding: 'utf8',
    });
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain('@zbp/sdd');
    await expect(access(join(unrelatedProject, 'pwned.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('ships a self-contained Claude Code Plugin manifest and PreToolUse guard hook', async () => {
    const manifest = JSON.parse(await readFile('plugins/team-sdd/.claude-plugin/plugin.json', 'utf8')) as {
      name: string;
      version: string;
      skills: string;
      mcpServers: string;
      hooks: string;
    };
    const hooks = JSON.parse(await readFile('plugins/team-sdd/hooks/hooks.json', 'utf8')) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ type: string; command: string }> }> };
    };

    expect(manifest).toMatchObject({
      name: 'team-sdd',
      skills: './skills/',
      mcpServers: './.claude-plugin/mcp.json',
      hooks: './hooks/hooks.json',
    });
    const guardCommand = hooks.hooks.PreToolUse[0]?.hooks[0]?.command ?? '';
    expect(guardCommand).toContain('${CLAUDE_PLUGIN_ROOT}/hooks/guard-hook.mjs');
    expect(guardCommand).not.toContain('..');

    const isolatedPluginDir = await createRoot();
    const projectDir = await createRoot();
    const standaloneScript = join(isolatedPluginDir, 'guard-hook.mjs');
    await copyFile('plugins/team-sdd/hooks/guard-hook.mjs', standaloneScript);

    const blocked = spawnSync(process.execPath, [standaloneScript], {
      cwd: projectDir,
      input: JSON.stringify({
        cwd: projectDir,
        tool_name: 'Write',
        tool_input: { file_path: join(projectDir, 'sdd/deliveries/DLV-001/delivery.yaml') },
      }),
      encoding: 'utf8',
    });
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain('GOVERNED_STATE_WRITE_BLOCKED');

    const allowed = spawnSync(process.execPath, [standaloneScript], {
      cwd: projectDir,
      input: JSON.stringify({
        cwd: projectDir,
        tool_name: 'Write',
        tool_input: { file_path: join(projectDir, 'sdd/deliveries/DLV-001/requirement.md') },
      }),
      encoding: 'utf8',
    });
    expect(allowed.status).toBe(0);

    // Invoked from a nested subdirectory of a Team SDD repo must still block writes to parent .sdd / delivery.yaml.
    const subDir = join(projectDir, 'apps', 'api');
    await mkdir(join(projectDir, '.sdd'), { recursive: true });
    await mkdir(subDir, { recursive: true });
    const nestedBlocked = spawnSync(process.execPath, [standaloneScript], {
      cwd: subDir,
      input: JSON.stringify({
        cwd: subDir,
        tool_name: 'Edit',
        tool_input: { file_path: '../../.sdd/events/DLV-001.jsonl' },
      }),
      encoding: 'utf8',
    });
    expect(nestedBlocked.status).toBe(2);
    expect(nestedBlocked.stderr).toContain('GOVERNED_STATE_WRITE_BLOCKED');

    // When payload omits cwd and hook runs outside the repo, fall back to CLAUDE_PROJECT_DIR.
    const envBlocked = spawnSync(process.execPath, [standaloneScript], {
      cwd: isolatedPluginDir,
      env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
      input: JSON.stringify({
        tool_name: 'Write',
        tool_input: { file_path: 'sdd/deliveries/DLV-001/delivery.yaml' },
      }),
      encoding: 'utf8',
    });
    expect(envBlocked.status).toBe(2);
    expect(envBlocked.stderr).toContain('GOVERNED_STATE_WRITE_BLOCKED');
  });
});
