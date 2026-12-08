import { execFile } from 'node:child_process';
import { access, appendFile, chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requirementPath } from '../../src/artifacts/artifact-store.js';
import { LocalDeliveryRepository } from '../../src/storage/local-repositories.js';
import { createSddService } from '../../src/workflow/service.js';
import { createProjectAgentInstaller } from '../../src/agents/index.js';

const execFileAsync = promisify(execFile);
const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-diagnostics-'));
  roots.push(root);
  return root;
}

async function initGitRepository(root: string): Promise<void> {
  await execFileAsync('git', ['init'], { cwd: root });
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Team SDD diagnostics and bounded repair', () => {
  it('reports a missing Hook in doctor and creates it only with fix', async () => {
    const root = await createRoot();
    await initGitRepository(root);
    const service = createSddService({ root });

    await expect(service.doctor()).resolves.toMatchObject({
      ok: false,
      fixes: [],
      findings: expect.arrayContaining([expect.objectContaining({ code: 'GIT_HOOK_MISSING' })]),
    });
    await expect(access(join(root, '.githooks/pre-commit'))).rejects.toMatchObject({ code: 'ENOENT' });

    await expect(service.doctor({ fix: true })).resolves.toMatchObject({
      fixes: expect.arrayContaining(['.githooks/pre-commit']),
    });
    await expect(readFile(join(root, '.githooks/pre-commit'), 'utf8')).resolves.toBe(
      '#!/usr/bin/env sh\nset -eu\nexec npx --no-install sdd verify --hook\n',
    );
  });

  it.skipIf(process.platform === 'win32')('re-inspects the Hook after local Git configuration fails during doctor fix (POSIX shim)', async () => {
    const root = await createRoot();
    const tools = join(root, 'tools');
    await mkdir(tools);
    const fakeGit = join(tools, 'git');
    await writeFile(fakeGit, `#!/usr/bin/env sh
if [ "$1" = "rev-parse" ] && [ "$2" = "--is-inside-work-tree" ]; then printf 'true\\n'; exit 0; fi
if [ "$1" = "rev-parse" ] && [ "$2" = "--show-toplevel" ]; then printf '%s\\n' '${root}'; exit 0; fi
if [ "$1" = "rev-parse" ] && [ "$2" = "--git-path" ]; then printf '%s\\n' '.git/hooks/pre-commit'; exit 0; fi
if [ "$1" = "config" ] && [ "$2" = "--get" ]; then exit 1; fi
if [ "$1" = "config" ] && [ "$2" = "--local" ]; then printf 'config denied\\n' >&2; exit 2; fi
exit 2
`);
    await chmod(fakeGit, 0o755);
    const originalPath = process.env.PATH;
    process.env.PATH = `${tools}:${originalPath ?? ''}`;
    try {
      const result = await createSddService({ root }).doctor({ fix: true });

      expect(result.findings).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'GIT_CONFIG_FAILED' }),
        expect.objectContaining({ code: 'GIT_HOOKS_PATH_INVALID' }),
      ]));
      expect(result.findings).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'GIT_HOOK_MISSING' }),
      ]));
      await expect(readFile(join(root, '.githooks/pre-commit'), 'utf8')).resolves.toContain('sdd verify --hook');
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it('initializes configuration outside Git without attempting Hook installation', async () => {
    const root = await createRoot();

    await expect(createSddService({ root }).init()).resolves.toMatchObject({ ok: true });

    await expect(readFile(join(root, '.sdd/config.yaml'), 'utf8')).resolves.toContain('delegation: auto');
    await expect(access(join(root, '.githooks/pre-commit'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('initializes outside Git even when the parent locale is Chinese', async () => {
    const root = await createRoot();
    const tools = join(root, 'tools');
    await mkdir(tools);
    // Simulate localized Git without depending on the installed locales or Git translations.
    await writeFile(join(tools, 'git'), `#!/bin/sh
if [ "$1" != "rev-parse" ] || [ "$2" != "--show-toplevel" ]; then exit 1; fi
if [ "$LC_ALL" = "C" ]; then
  printf '%s\\n' 'fatal: not a git repository (or any of the parent directories): .git' >&2
else
  printf '%s\\n' '致命错误：不是 git 仓库（或者任何父目录）：.git' >&2
fi
exit 128
`, { mode: 0o755 });
    vi.stubEnv('PATH', `${tools}${delimiter}${process.env.PATH ?? ''}`);
    vi.stubEnv('LC_ALL', 'zh_CN.UTF-8');

    await expect(createSddService({ root }).init()).resolves.toMatchObject({ ok: true });
    expect(process.env.LC_ALL).toBe('zh_CN.UTF-8');
    const config = await readFile(join(root, '.sdd/config.yaml'), 'utf8');
    expect(config).toContain('method: native');
    expect(config).toContain('delegation: auto');
    await expect(access(join(root, '.githooks/pre-commit'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('installs the Hook during initialization inside Git', async () => {
    const root = await createRoot();
    await initGitRepository(root);

    await createSddService({ root }).init();

    await expect(readFile(join(root, '.githooks/pre-commit'), 'utf8')).resolves.toContain('sdd verify --hook');
    await expect(execFileAsync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: root }))
      .resolves.toMatchObject({ stdout: '.githooks\n' });
  });

  it('changes only the supported execution strategy', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });
    const deliveryYaml = join(root, 'sdd/deliveries/DLV-001/delivery.yaml');
    const eventLog = join(root, '.sdd/events/DLV-001.jsonl');
    const deliveryBefore = await readFile(deliveryYaml, 'utf8');
    const eventsBefore = await readFile(eventLog, 'utf8');

    const expectedConfig = {
      version: 1,
      execution: { method: 'native', delegation: 'subagent' },
      checks: {
        test: ['npm', 'test'],
        typecheck: ['npm', 'run', 'typecheck'],
        build: ['npm', 'run', 'build'],
      },
    };
    await expect(service.setExecutionStrategy({ strategy: 'subagent' })).resolves.toEqual(expectedConfig);
    await expect(service.getConfig()).resolves.toEqual(expectedConfig);
    await expect(readFile(deliveryYaml, 'utf8')).resolves.toBe(deliveryBefore);
    await expect(readFile(eventLog, 'utf8')).resolves.toBe(eventsBefore);
  });

  it('reports a simulated Node.js version below 22.12', async () => {
    const root = await createRoot();

    await expect(createSddService({ root, nodeVersion: '22.11.0' }).doctor()).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({
        code: 'NODE_VERSION_UNSUPPORTED',
        message: expect.stringContaining('22.11.0'),
      })]),
    });
  });

  it('reports missing and invalid project configuration', async () => {
    const missingRoot = await createRoot();
    await expect(createSddService({ root: missingRoot }).doctor()).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({ code: 'PROJECT_CONFIG_INVALID' })]),
    });

    const invalidRoot = await createRoot();
    await mkdir(join(invalidRoot, '.sdd'));
    await writeFile(join(invalidRoot, '.sdd/config.yaml'), 'version: 1\nexecution:\n  strategy: remote\n');
    await expect(createSddService({ root: invalidRoot }).doctor()).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({ code: 'PROJECT_CONFIG_INVALID' })]),
    });
  });

  it('diagnoses a synchronized Agent adapter with missing local runtime and command files', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    await createProjectAgentInstaller().sync({ root, agents: ['claude'] });

    await expect(service.doctor()).resolves.toMatchObject({
      findings: expect.arrayContaining([
        expect.objectContaining({
          code: 'PROJECT_PACKAGE_MISSING',
          nextStep: 'Run npx @zbp/sdd init --agents <selection> --install.',
        }),
      ]),
    });

    await rm(join(root, '.claude/commands/sdd/new.md'));
    await expect(service.doctor()).resolves.toMatchObject({
      findings: expect.arrayContaining([
        expect.objectContaining({
          code: 'AGENT_ADAPTER_MISSING',
          artifact: '.claude/commands/sdd/new.md',
        }),
      ]),
    });

    await rm(join(root, '.claude/settings.json'));
    await expect(service.doctor()).resolves.toMatchObject({
      findings: expect.arrayContaining([
        expect.objectContaining({
          code: 'CLAUDE_GUARD_HOOK_MISSING',
          artifact: '.claude/settings.json',
        }),
      ]),
    });
  });

  it('reports approval MCP tools granted automatic permission in project settings', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    await createProjectAgentInstaller().sync({ root, agents: ['claude', 'codebuddy', 'codex'] });
    await writeFile(join(root, '.claude/settings.local.json'), JSON.stringify({
      permissions: { allow: ['Read', 'mcp__team-sdd__sdd_approve'] },
    }));
    await writeFile(join(root, '.codebuddy/settings.local.json'), JSON.stringify({
      permissions: { allow: ['mcp__team_sdd__*'] },
    }));
    await mkdir(join(root, '.codex'));
    await writeFile(join(root, '.codex/config.toml'), [
      '[plugins."team-sdd@team-sdd-project".mcp_servers.team-sdd.tools.sdd_decide_design]',
      'approval_mode = "approve"',
    ].join('\n'));
    const { findings } = await service.doctor();
    expect(findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'APPROVAL_TOOL_AUTO_ALLOWED', artifact: '.claude/settings.local.json' }),
      expect.objectContaining({ code: 'APPROVAL_TOOL_AUTO_ALLOWED', artifact: '.codebuddy/settings.local.json' }),
      expect.objectContaining({ code: 'APPROVAL_TOOL_AUTO_ALLOWED', artifact: '.codex/config.toml' }),
    ]));
  });

  it('diagnoses non-Node check presets using their native project manifest instead of package.json', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    await service.setCheckPreset({ preset: 'go' });

    const missingGoMod = await service.doctor();
    expect(missingGoMod.findings.some((f) => f.code === 'PACKAGE_MANIFEST_INVALID' || f.code === 'PACKAGE_COMMAND_MISSING')).toBe(false);
    expect(missingGoMod.findings).toContainEqual(expect.objectContaining({
      code: 'PROJECT_MANIFEST_MISSING',
      artifact: 'go.mod',
    }));

    await writeFile(join(root, 'go.mod'), 'module example.com/demo\n\ngo 1.23\n');
    const withGoMod = await service.doctor();
    expect(withGoMod.findings.some((f) => f.code === 'PROJECT_MANIFEST_MISSING')).toBe(false);

    // Gradle preset requires both build.gradle(.kts) AND executable gradlew wrapper.
    await service.setCheckPreset({ preset: 'gradle' });
    await writeFile(join(root, 'build.gradle.kts'), '// gradle\n');
    const missingWrapper = await service.doctor();
    expect(missingWrapper.findings).toContainEqual(expect.objectContaining({
      code: 'PROJECT_WRAPPER_MISSING',
      artifact: process.platform === 'win32' ? 'gradlew.bat' : 'gradlew',
    }));

    const wrapperPath = join(root, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
    await writeFile(wrapperPath, '#!/usr/bin/env sh\nexit 0\n', { mode: 0o644 });
    if (process.platform !== 'win32') {
      const nonExecutable = await service.doctor();
      expect(nonExecutable.findings).toContainEqual(expect.objectContaining({
        code: 'PROJECT_WRAPPER_MISSING',
        artifact: 'gradlew',
      }));
      await chmod(wrapperPath, 0o755);
    }
    const withWrapper = await service.doctor();
    expect(withWrapper.findings.some((f) => f.code === 'PROJECT_WRAPPER_MISSING')).toBe(false);
  });

  it('recognizes .slnx files but not similarly named directories for .NET', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    await service.setCheckPreset({ preset: 'dotnet' });
    await mkdir(join(root, 'NotAProject.csproj'));
    expect((await service.doctor()).findings.map(({ code }) => code)).toContain('PROJECT_MANIFEST_MISSING');
    await writeFile(join(root, 'Workspace.slnx'), '<Solution />');
    expect((await service.doctor()).findings.map(({ code }) => code)).not.toContain('PROJECT_MANIFEST_MISSING');
  });

  it('does not treat the documentation-only integrations directory as a required runtime adapter', async () => {
    const root = await createRoot();
    await mkdir(join(root, 'integrations'), { recursive: true });
    await writeFile(join(root, 'integrations/README.md'), '# Development notes\n');

    const result = await createSddService({ root }).doctor();

    expect(result.findings.map(({ code }) => code)).not.toContain('INTEGRATION_SOURCE_INVALID');
    expect(result.findings.map(({ code }) => code)).not.toContain('INTEGRATION_SOURCE_UNREADABLE');
  });

  it('rejects an unsupported execution strategy without changing configuration', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    const configPath = join(root, '.sdd/config.yaml');
    const before = await readFile(configPath, 'utf8');

    await expect(service.setExecutionStrategy({ strategy: 'remote' as never })).rejects.toMatchObject({
      code: 'EXECUTION_STRATEGY_UNSUPPORTED',
    });
    await expect(readFile(configPath, 'utf8')).resolves.toBe(before);
  });

  it('inspects current approval hashes and returns recorded events', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved scope');
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'reviewer' });

    await expect(service.inspect({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      delivery: { id: 'DLV-001' },
      activity: 'REQUIREMENT',
      next: { activity: 'REQUIREMENT' },
      approvalsCurrent: { requirement: true, design: false, spec: false },
    });
    await expect(service.events({ deliveryId: 'DLV-001' })).resolves.toEqual([
      expect.objectContaining({ type: 'delivery.created' }),
      expect.objectContaining({ type: 'requirement.approved' }),
    ]);

    await appendFile(path, '\nChanged after approval.\n');
    await expect(service.inspect({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      approvalsCurrent: { requirement: false, design: false, spec: false },
    });
  });

  it('returns the first non-DONE Spec Pack as the active inspection Spec', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });
    const deliveries = new LocalDeliveryRepository(root);
    const delivery = await deliveries.read('DLV-001');
    await deliveries.save({
      ...delivery,
      state: 'EXECUTION',
      specs: [
        { id: 'SP-001', title: 'Completed records', state: 'DONE', dependencies: [], acceptanceCriteria: ['AC-1'] },
        { id: 'SP-002', title: 'Active records', state: 'PLAN', dependencies: [], acceptanceCriteria: ['AC-2'] },
      ],
    });

    await expect(service.inspect({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      activeSpec: { id: 'SP-002', state: 'PLAN' },
    });
  });

  it('keeps repair dry-run non-mutating and never rewrites authored or historical data', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });
    const deliveryYaml = join(root, 'sdd/deliveries/DLV-001/delivery.yaml');
    const eventLog = join(root, '.sdd/events/DLV-001.jsonl');
    const requirement = requirementPath(root, 'DLV-001');
    await writeFile(requirement, 'authored requirement\n');
    const deliveryBefore = await readFile(deliveryYaml, 'utf8');
    const eventsBefore = await readFile(eventLog, 'utf8');
    const requirementBefore = await readFile(requirement, 'utf8');

    await expect(service.repair({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      applied: false,
      actions: ['sdd/deliveries/DLV-001/specs'],
    });
    await expect(access(join(root, 'sdd/deliveries/DLV-001/specs'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(deliveryYaml, 'utf8')).resolves.toBe(deliveryBefore);
    await expect(readFile(eventLog, 'utf8')).resolves.toBe(eventsBefore);
    await expect(readFile(requirement, 'utf8')).resolves.toBe(requirementBefore);

    await expect(service.repair({ deliveryId: 'DLV-001', apply: true })).resolves.toMatchObject({
      applied: true,
      actions: ['sdd/deliveries/DLV-001/specs'],
    });
    await expect(access(join(root, 'sdd/deliveries/DLV-001/specs'))).resolves.toBeUndefined();
    await expect(readFile(deliveryYaml, 'utf8')).resolves.toBe(deliveryBefore);
    await expect(readFile(eventLog, 'utf8')).resolves.toBe(eventsBefore);
    await expect(readFile(requirement, 'utf8')).resolves.toBe(requirementBefore);
  });

  it('repair rejects absent Delivery metadata without making directories', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await expect(service.repair({ deliveryId: 'DLV-404', apply: true })).rejects.toMatchObject({ code: 'INVALID_DELIVERY_METADATA' });
    await expect(access(join(root, '.sdd'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(join(root, 'sdd'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects an invalid repair Delivery ID before creating directories', async () => {
    const root = await createRoot();
    const service = createSddService({ root });

    await expect(service.repair({ deliveryId: 'DLV-../../escaped' as never, apply: true }))
      .rejects.toThrow('Invalid Delivery ID');
    await expect(access(join(root, 'sdd/deliveries/escaped'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(join(root, '.sdd'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects symlinked repair ancestors before creating any outside directory', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    await symlink(outside, join(root, 'sdd'), process.platform === 'win32' ? 'junction' : 'dir');

    await expect(createSddService({ root }).repair({ deliveryId: 'DLV-001', apply: true }))
      .rejects.toMatchObject({ name: 'DomainError', code: 'REPAIR_PATH_UNSAFE' });
    await expect(access(join(outside, 'deliveries'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(join(root, '.sdd'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
