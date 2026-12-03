import { canCreateFileSymlinks } from '../helpers/file-symlinks.js';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { gitHookContract, inspectGitHook, installGitHook } from '../../src/integrations/git-hook.js';
import { defaultProjectConfig, writeProjectConfig } from '../../src/config/project-config.js';
import { createSddService } from '../../src/workflow/service.js';

const execFileAsync = promisify(execFile);
const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-hook-'));
  roots.push(root);
  return root;
}

async function initGitRepository(root: string): Promise<void> {
  await execFileAsync('git', ['init'], { cwd: root });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Git Hook installation', () => {
  it('writes the executable pre-commit contract and configures only the local Hook path', async () => {
    const root = await createRoot();
    await initGitRepository(root);

    await installGitHook(root);

    const hookPath = join(root, '.githooks', 'pre-commit');
    await expect(readFile(hookPath, 'utf8')).resolves.toBe(
      '#!/usr/bin/env sh\nset -eu\nexec npx --no-install sdd verify --hook\n',
    );
    if (process.platform !== 'win32') expect((await stat(hookPath)).mode & 0o777).toBe(0o755);
    else expect((await stat(hookPath)).isFile()).toBe(true);
    await expect(execFileAsync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: root }))
      .resolves.toMatchObject({ stdout: '.githooks\n' });
    await expect(inspectGitHook(root)).resolves.toEqual({ ok: true, findings: [] });
  });

  it('returns a structured Domain Error when installation is attempted outside Git', async () => {
    const root = await createRoot();

    await expect(installGitHook(root)).rejects.toMatchObject({
      name: 'DomainError',
      code: 'GIT_REPOSITORY_REQUIRED',
    });
  });

  it('rejects a nested directory because the SDD project root must equal the Git root', async () => {
    const root = await createRoot();
    await initGitRepository(root);
    const nested = join(root, 'packages', 'student-records');
    await mkdir(nested, { recursive: true });

    await expect(installGitHook(nested)).rejects.toMatchObject({
      name: 'DomainError',
      code: 'GIT_PROJECT_ROOT_REQUIRED',
    });
    await expect(inspectGitHook(nested)).resolves.toMatchObject({
      ok: false,
      findings: [expect.objectContaining({ code: 'GIT_PROJECT_ROOT_REQUIRED' })],
    });
    await expect(readFile(join(nested, '.githooks/pre-commit'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(createSddService({ root: nested }).init()).rejects.toMatchObject({ code: 'GIT_PROJECT_ROOT_REQUIRED' });
    await expect(stat(join(nested, '.sdd'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('leaves the preset unset when init is blocked by an existing Hook', async () => {
    const root = await createRoot();
    await initGitRepository(root);
    const hookPath = join(root, '.git/hooks/pre-commit');
    const customHook = '#!/usr/bin/env sh\necho custom hook\n';
    await writeFile(hookPath, customHook);
    const service = createSddService({ root });

    await expect(service.init({ checksPreset: 'maven' })).rejects.toMatchObject({ code: 'GIT_HOOK_CONFLICT' });
    await expect(stat(join(root, '.sdd'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(hookPath, 'utf8')).resolves.toBe(customHook);

    await rm(hookPath);
    await expect(service.init({ checksPreset: 'go' })).resolves.toMatchObject({ checks: { preset: 'go', source: 'explicit' } });
    await expect(readFile(join(root, '.githooks/pre-commit'), 'utf8')).resolves.toBe(gitHookContract);
  });

  it('rejects a symlinked Hook directory without changing the outside Hook', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    await initGitRepository(root);
    const outsideHook = join(outside, 'pre-commit');
    await writeFile(outsideHook, 'outside sentinel\n');
    await symlink(outside, join(root, '.githooks'), process.platform === 'win32' ? 'junction' : 'dir');

    await expect(installGitHook(root)).rejects.toMatchObject({
      name: 'DomainError',
      code: 'GIT_HOOK_PATH_UNSAFE',
    });
    await expect(readFile(outsideHook, 'utf8')).resolves.toBe('outside sentinel\n');
    await expect(inspectGitHook(root)).resolves.toMatchObject({
      ok: false,
      findings: [expect.objectContaining({ code: 'GIT_HOOK_PATH_UNSAFE' })],
    });
    await expect(readFile(outsideHook, 'utf8')).resolves.toBe('outside sentinel\n');
  });

  it.skipIf(!canCreateFileSymlinks)('rejects a symlinked pre-commit file without changing its outside target', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    await initGitRepository(root);
    const hookDirectory = join(root, '.githooks');
    const outsideHook = join(outside, 'external-pre-commit');
    await mkdir(hookDirectory);
    await writeFile(outsideHook, 'external hook sentinel\n');
    await symlink(outsideHook, join(hookDirectory, 'pre-commit'));

    await expect(installGitHook(root)).rejects.toMatchObject({
      name: 'DomainError',
      code: 'GIT_HOOK_PATH_UNSAFE',
    });
    await expect(readFile(outsideHook, 'utf8')).resolves.toBe('external hook sentinel\n');
    await expect(inspectGitHook(root)).resolves.toMatchObject({
      ok: false,
      findings: [expect.objectContaining({ code: 'GIT_HOOK_PATH_UNSAFE' })],
    });
    await expect(readFile(outsideHook, 'utf8')).resolves.toBe('external hook sentinel\n');
  });

  it('reports a custom regular Hook as a conflict and never overwrites it during doctor fix', async () => {
    const root = await createRoot();
    await initGitRepository(root);
    await mkdir(join(root, '.githooks'));
    const hookPath = join(root, '.githooks/pre-commit');
    await writeFile(hookPath, '#!/usr/bin/env sh\necho custom hook\n');
    await writeProjectConfig(root, defaultProjectConfig);
    const before = await readFile(hookPath, 'utf8');

    await expect(inspectGitHook(root)).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'GIT_HOOK_CONFLICT' })]),
    });
    await expect(installGitHook(root)).rejects.toMatchObject({ code: 'GIT_HOOK_CONFLICT' });
    await expect(createSddService({ root }).doctor({ fix: true })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({ code: 'GIT_HOOK_CONFLICT' })]),
    });
    await expect(readFile(hookPath, 'utf8')).resolves.toBe(before);
  });

  it('preserves an existing effective default Git Hook instead of redirecting hooksPath', async () => {
    const root = await createRoot();
    await initGitRepository(root);
    const hookPath = join(root, '.git/hooks/pre-commit');
    await writeFile(hookPath, '#!/usr/bin/env sh\necho default custom hook\n');
    await writeProjectConfig(root, defaultProjectConfig);
    const before = await readFile(hookPath, 'utf8');

    await expect(installGitHook(root)).rejects.toMatchObject({ code: 'GIT_HOOK_CONFLICT' });
    await expect(createSddService({ root }).doctor({ fix: true })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({ code: 'GIT_HOOK_CONFLICT' })]),
    });
    await expect(readFile(hookPath, 'utf8')).resolves.toBe(before);
    await expect(execFileAsync('git', ['config', '--local', '--get', 'core.hooksPath'], { cwd: root }))
      .rejects.toMatchObject({ code: 1 });
  });

  it('does not override an effective global hooksPath even when no hook file exists', async () => {
    const root = await createRoot();
    const config = join(await createRoot(), 'gitconfig');
    const oldConfig = process.env.GIT_CONFIG_GLOBAL;
    await initGitRepository(root);
    await execFileAsync('git', ['config', '--file', config, 'core.hooksPath', 'external-hooks'], { cwd: root });
    process.env.GIT_CONFIG_GLOBAL = config;
    try {
      await expect(installGitHook(root)).rejects.toMatchObject({ code: 'GIT_HOOK_CONFLICT' });
      await expect(inspectGitHook(root)).resolves.toMatchObject({ findings: expect.arrayContaining([
        expect.objectContaining({ code: 'GIT_HOOK_CONFLICT' }),
      ]) });
      await expect(stat(join(root, '.githooks'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      if (oldConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = oldConfig;
    }
  });

  it('preserves the common pre-commit hook resolved from a real linked worktree', async () => {
    const root = await createRoot();
    const linked = join(await createRoot(), 'linked');
    await initGitRepository(root);
    await execFileAsync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture'], { cwd: root });
    await execFileAsync('git', ['worktree', 'add', '--detach', linked], { cwd: root });
    const commonHook = join(root, '.git/hooks/pre-commit');
    await writeFile(commonHook, '# fixture hook');
    await expect(installGitHook(linked)).rejects.toMatchObject({ code: 'GIT_HOOK_CONFLICT' });
    await expect(readFile(commonHook, 'utf8')).resolves.toBe('# fixture hook');
    await rm(commonHook);
    await installGitHook(linked);
    await expect(inspectGitHook(linked)).resolves.toMatchObject({ ok: true });
    await expect(inspectGitHook(root)).resolves.toMatchObject({ findings: [expect.objectContaining({ code: 'GIT_HOOK_MISSING' })] });
  });

  it('preserves the effective default Hook of a Git submodule', async () => {
    const root = await createRoot();
    const source = await createRoot();
    await initGitRepository(root);
    await initGitRepository(source);
    await execFileAsync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture'], { cwd: source });
    await execFileAsync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'child'], { cwd: root });
    const child = join(root, 'child');
    const effectiveHook = join(root, '.git/modules/child/hooks/pre-commit');
    await writeFile(effectiveHook, '# submodule fixture');
    await expect(installGitHook(child)).rejects.toMatchObject({ code: 'GIT_HOOK_CONFLICT' });
    await expect(readFile(effectiveHook, 'utf8')).resolves.toBe('# submodule fixture');
  });

  it('repairs owned CRLF without replacing valid POSIX permissions', async () => {
    const root = await createRoot();
    await initGitRepository(root);
    await installGitHook(root);
    const hook = join(root, '.githooks/pre-commit');
    if (process.platform !== 'win32') await chmod(hook, 0o775);
    await expect(inspectGitHook(root)).resolves.toMatchObject({ ok: true });
    await writeFile(hook, gitHookContract.replaceAll('\n', '\r\n'));
    await expect(inspectGitHook(root)).resolves.toMatchObject({ findings: [expect.objectContaining({ code: 'GIT_HOOK_INVALID' })] });
    await installGitHook(root);
    await expect(readFile(hook, 'utf8')).resolves.toBe(gitHookContract);
    if (process.platform !== 'win32') expect((await stat(hook)).mode & 0o777).toBe(0o775);
  });

});
