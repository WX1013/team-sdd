import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli, type CliDependencies } from '../src/cli.js';
import { packageManifest } from '../src/package-info.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-cli-agent-install-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function createDependencies(): { dependencies: CliDependencies; sync: ReturnType<typeof vi.fn>; install: ReturnType<typeof vi.fn>; register: ReturnType<typeof vi.fn> } {
  const sync = vi.fn(async () => ({ installed: [], unchanged: [], warnings: [] }));
  const install = vi.fn(async () => undefined);
  const register = vi.fn(async () => undefined);
  return {
    dependencies: {
      projectAgentInstaller: {
        sync,
        inspect: vi.fn(async () => []),
        remove: vi.fn(async () => ({ removed: [], skipped: [] })),
        prune: vi.fn(async () => ({ removed: [], skipped: [] })),
      },
      installCurrentPackage: install,
      registerCodexProjectMarketplace: register,
      packageManifest: { name: '@zbp/sdd', version: '0.1.2' },
    },
    sync,
    install,
    register,
  };
}

describe('Agent installation CLI', () => {
  it.each([
    ['package.json', 'node'],
    ['pom.xml', 'maven'],
    ['build.gradle.kts', 'gradle'],
    ['go.mod', 'go'],
    ['pyproject.toml', 'python'],
    ['requirements.txt', 'python'],
    ['backend.slnx', 'dotnet'],
  ])('detects %s before --install writes the tooling manifest', async (manifest, preset) => {
    const root = await createRoot();
    await writeFile(join(root, manifest), '');
    const { dependencies, install } = createDependencies();
    install.mockImplementationOnce(async () => {
      if (manifest !== 'package.json') await writeFile(join(root, 'package.json'), '{"private":true}');
    });

    const result = await runCli(['init', '--install'], root, dependencies);

    expect(result).toMatchObject({ exitCode: 0, stdout: expect.stringContaining(`checks.preset: ${preset}（自动检测）`) });
    const config = await runCli(['config', 'show'], root);
    expect(config.stdout).toContain(`checks.preset: ${preset}`);
  });

  it('requires an explicit preset for mixed-language roots before creating config or installing', async () => {
    const root = await createRoot();
    await writeFile(join(root, 'package.json'), '{}');
    await writeFile(join(root, 'pom.xml'), '<project/>');
    const { dependencies, install, sync } = createDependencies();

    const ambiguous = await runCli(['init', '--install'], root, dependencies);

    expect(ambiguous).toMatchObject({ exitCode: 1, stderr: expect.stringMatching(/node.*maven.*--checks-preset/) });
    expect(install).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
    await expect(access(join(root, '.sdd/config.yaml'))).rejects.toMatchObject({ code: 'ENOENT' });

    await expect(runCli(['init', '--install', '--checks-preset', 'maven'], root, dependencies)).resolves.toMatchObject({
      exitCode: 0, stdout: expect.stringContaining('checks.preset: maven（显式指定）'),
    });
  });

  it('preserves an existing configuration byte for byte when manifests change', async () => {
    const root = await createRoot();
    const { dependencies } = createDependencies();
    const configPath = join(root, '.sdd', 'config.yaml');
    await mkdir(join(root, 'pom.xml'));
    await expect(runCli(['init'], root, dependencies)).resolves.toMatchObject({ exitCode: 0, stdout: expect.stringContaining('checks.preset: node（未检测到项目清单，使用默认值）') });
    const original = `# Team settings\n${await readFile(configPath, 'utf8')}`;
    await writeFile(configPath, original);
    await writeFile(join(root, 'go.mod'), 'module example.com/fixture');

    await expect(runCli(['init'], root, dependencies)).resolves.toMatchObject({ exitCode: 0, stdout: expect.stringContaining('checks.preset: node（沿用已有配置）') });
    await expect(runCli(['init', '--checks-preset', 'go'], root, dependencies)).resolves.toMatchObject({ exitCode: 1, stderr: expect.stringContaining('config set checks.preset go') });
    await expect(readFile(configPath, 'utf8')).resolves.toBe(original);
  });

  it('synchronizes shared Skills when no Agent option is supplied', async () => {
    const root = await createRoot();
    const { dependencies, sync } = createDependencies();

    const result = await runCli(['init'], root, dependencies);

    expect(result.exitCode).toBe(0);
    expect(sync).toHaveBeenCalledWith({ root, agents: [] });
    expect(result.stdout).toContain('.agents/skills/team-sdd/SKILL.md');
    expect(result.stdout).toContain('No host adapter or MCP was configured by this command');
    expect(result.stdout).toMatch(/^请读取 \.agents\/skills\/team-sdd\/SKILL\.md。.*开始或继续交付/m);
    expect(result.stdout).toContain('每个 Spec 都需要独立子智能体审查');
    expect(result.stdout).not.toMatch(/重新打开项目|\/sdd[:-]doctor/);
  });

  it('installs the local package and shared Skills without selecting a brand', async () => {
    const root = await createRoot();
    const install = vi.fn(async () => undefined);
    const result = await runCli(['init', '--install'], root, { installCurrentPackage: install });
    expect(result).toMatchObject({ exitCode: 0 });
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ root, packageName: '@zbp/sdd' }));
    const guide = join(root, '.agents/skills/team-sdd/SKILL.md');
    await expect(readFile(guide, 'utf8')).resolves.toContain('npx sdd agent context');
    for (const path of ['.mcp.json', '.claude', '.codebuddy', '.agents/plugins']) {
      await expect(access(join(root, path))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    await runCli(['config', 'set', 'execution.method', 'superpowers'], root);
    const configPath = join(root, '.sdd/config.yaml');
    const config = await readFile(configPath, 'utf8');
    await expect(runCli(['init'], root)).resolves.toMatchObject({ exitCode: 0 });
    await expect(readFile(configPath, 'utf8')).resolves.toBe(config);
    await rm(guide);
    const doctor = await runCli(['doctor', '--json'], root);
    expect(JSON.parse(doctor.stdout).findings).toContainEqual(expect.objectContaining({ code: 'SHARED_SKILL_UNAVAILABLE' }));
    await expect(runCli(['agents', 'sync'], root)).resolves.toMatchObject({ exitCode: 0 });
    await expect(readFile(guide, 'utf8')).resolves.toContain('npx sdd agent context');
  });

  it('installs then synchronizes selected adapters and registers Codex only when explicit', async () => {
    const root = await createRoot();
    const { dependencies, sync, install, register } = createDependencies();

    const result = await runCli(['init', '--agents', 'claude,codex', '--install', '--register-codex'], root, dependencies);

    expect(result.exitCode).toBe(0);
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ root, packageName: '@zbp/sdd', version: '0.1.2' }));
    expect(sync).toHaveBeenCalledWith({ root, agents: ['claude', 'codex'] });
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ root }));
  });

  it.each([
    ['claude', false, 'Claude Code', '/sdd:doctor'],
    ['codebuddy', false, 'CodeBuddy', '/sdd:doctor'],
    ['codex', true, 'Codex', '/sdd-doctor'],
    ['cursor', false, 'Cursor', 'sdd_doctor'],
  ] as const)('shows a host-specific first-run check for %s', async (agent, registersCodex, host, doctor) => {
    const root = await createRoot();
    const { dependencies, sync, install, register } = createDependencies();
    const args = ['init', '--agents', agent, '--install', ...(registersCodex ? ['--register-codex'] : [])];

    const result = await runCli(args, root, dependencies);

    expect(result.exitCode).toBe(0);
    expect(install).toHaveBeenCalledOnce();
    expect(sync).toHaveBeenCalledWith({ root, agents: [agent] });
    expect(register).toHaveBeenCalledTimes(registersCodex ? 1 : 0);
    const guide = result.stdout.split('开始使用 Team SDD')[1] ?? '';
    expect(guide).toContain('重新打开项目');
    expect(guide).toMatch(new RegExp(`${host}[^\\n]*${doctor}`));
    expect(guide).toContain('请读取 .agents/skills/team-sdd/SKILL.md');
  });

  it('offers the shared Skill when Codex registration is omitted', async () => {
    const root = await createRoot();
    const { dependencies, register } = createDependencies();

    const result = await runCli(['init', '--agents', 'codex'], root, dependencies);

    expect(result.exitCode).toBe(0);
    expect(register).not.toHaveBeenCalled();
    expect(result.stdout).toContain('--register-codex');
    expect(result.stdout).toContain('请读取 .agents/skills/team-sdd/SKILL.md');
    expect(result.stdout).not.toContain('/sdd-doctor');
  });

  it('installs the current published package version by default', async () => {
    const root = await createRoot();
    const install = vi.fn(async () => undefined);

    const result = await runCli(['init', '--agents', 'claude', '--install'], root, {
      projectAgentInstaller: {
        sync: vi.fn(async () => ({ installed: [], unchanged: [], warnings: [] })),
        inspect: vi.fn(async () => []),
        remove: vi.fn(async () => ({ removed: [], skipped: [] })),
        prune: vi.fn(async () => ({ removed: [], skipped: [] })),
      },
      installCurrentPackage: install,
    });

    expect(result.exitCode).toBe(0);
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ root, packageName: packageManifest.name, version: packageManifest.version }));
  });

  it('rejects invalid selection and Codex registration without Codex', async () => {
    const root = await createRoot();
    const { dependencies } = createDependencies();

    await expect(runCli(['init', '--agents', 'claude,unknown'], root, dependencies)).resolves.toMatchObject({ exitCode: 1 });
    await expect(runCli(['init', '--agents', 'claude', '--register-codex'], root, dependencies)).resolves.toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining('--register-codex requires selecting codex'),
    });
  });

  it('synchronizes adapters without running npm install', async () => {
    const root = await createRoot();
    const { dependencies, sync, install } = createDependencies();

    const result = await runCli(['agents', 'sync', '--agents', 'codebuddy'], root, dependencies);

    expect(result.exitCode).toBe(0);
    expect(sync).toHaveBeenCalledWith({ root, agents: ['codebuddy'] });
    expect(install).not.toHaveBeenCalled();
    expect(result.stdout).not.toContain('开始使用 Team SDD');
  });

  it('installs core-only Skills through --skills core and keeps doctor clean for core-only projects', async () => {
    const root = await createRoot();
    const result = await runCli(['init', '--skills', 'core'], root);

    expect(result.exitCode).toBe(0);
    await expect(readFile(join(root, '.agents/skills/team-sdd/SKILL.md'), 'utf8')).resolves.toContain('Team SDD');
    await expect(access(join(root, '.agents/skills/zbp-aio-integration/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(join(root, '.agents/skills/zbp-message-integration/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });

    const doctor = await runCli(['doctor', '--json'], root);
    const findings = JSON.parse(doctor.stdout).findings as Array<{ code: string; artifact: string }>;
    expect(findings.some((finding) => finding.code === 'SHARED_SKILL_UNAVAILABLE')).toBe(false);
  });

  it('removes a host adapter via agents remove and cleans stale skills via agents prune', async () => {
    const root = await createRoot();
    await runCli(['init', '--agents', 'cursor'], root);
    await expect(readFile(join(root, '.cursor/rules/team-sdd.mdc'), 'utf8')).resolves.toContain('Team SDD');

    const removed = await runCli(['agents', 'remove', '--agents', 'cursor'], root);
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).toContain('.cursor/rules/team-sdd.mdc');
    await expect(access(join(root, '.cursor/rules/team-sdd.mdc'))).rejects.toMatchObject({ code: 'ENOENT' });

    await runCli(['agents', 'sync', '--skills', 'core'], root);
    const pruned = await runCli(['agents', 'prune'], root);
    expect(pruned.exitCode).toBe(0);
    expect(pruned.stdout).toContain('.agents/skills/zbp-aio-integration/SKILL.md');
    await expect(access(join(root, '.agents/skills/zbp-aio-integration/SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
