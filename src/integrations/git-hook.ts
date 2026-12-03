import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { AuditFinding, AuditResult } from '../audit/types.js';
import { DomainError } from '../domain/errors.js';

const execFileAsync = promisify(execFile);

export const gitHookContract = '#!/usr/bin/env sh\nset -eu\nexec npx --no-install sdd verify --hook\n';

function finding(code: string, message: string, artifact: string, nextStep: string): AuditFinding {
  return { code, message, artifact, nextStep };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | number | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code?: string | number }).code
    : undefined;
}

async function assertGitProjectRoot(root: string): Promise<void> {
  try {
    // Normalize this probe's stderr before classifying Git's locale-dependent error.
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root,
      env: { ...process.env, LC_ALL: 'C' },
    });
    const [projectRoot, gitRoot] = await Promise.all([realpath(root), realpath(stdout.trim())]);
    if (projectRoot !== gitRoot) {
      throw new DomainError('GIT_PROJECT_ROOT_REQUIRED', `Team SDD project root ${projectRoot} must equal Git root ${gitRoot}`);
    }
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (errorCode(error) === 'ENOENT') {
      throw new DomainError('GIT_UNAVAILABLE', `Git is not available: ${errorMessage(error)}`);
    }
    const stderr = typeof error === 'object' && error !== null && 'stderr' in error
      ? String((error as { stderr?: unknown }).stderr)
      : '';
    if (stderr.includes('not a git repository')) {
      throw new DomainError('GIT_REPOSITORY_REQUIRED', `Not a Git working tree: ${root}`);
    }
    throw new DomainError('GIT_UNAVAILABLE', `Unable to use Git in ${root}: ${errorMessage(error)}`);
  }
}

async function assertGitHookPathSafe(root: string): Promise<void> {
  const directory = join(root, '.githooks');
  const hookPath = join(directory, 'pre-commit');
  let directoryMetadata;
  try {
    directoryMetadata = await lstat(directory);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
  if (directoryMetadata.isSymbolicLink() || !directoryMetadata.isDirectory()) {
    throw new DomainError('GIT_HOOK_PATH_UNSAFE', `Git Hook directory must be a real directory: ${directory}`);
  }

  try {
    const hookMetadata = await lstat(hookPath);
    if (hookMetadata.isSymbolicLink() || !hookMetadata.isFile()) {
      throw new DomainError('GIT_HOOK_PATH_UNSAFE', `Git Hook must be a real file: ${hookPath}`);
    }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
}

type EffectiveHook = { target: string; managed: boolean; conflict?: string };

async function inspectEffectiveHook(root: string): Promise<EffectiveHook> {
  const { stdout } = await execFileAsync('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd: root });
  const target = resolve(root, stdout.trimEnd());
  if (target === resolve(root, '.githooks/pre-commit')) return { target, managed: true };

  // Respect all config scopes (including global, worktree and environment). An explicitly
  // configured directory is policy even if its pre-commit file has not been provisioned.
  try {
    await execFileAsync('git', ['config', '--get', 'core.hooksPath'], { cwd: root });
    return { target, managed: false, conflict: `Git is configured to use another Hook path: ${target}` };
  } catch (error) {
    if (errorCode(error) !== 1) throw error;
  }
  try {
    await lstat(target);
    return { target, managed: false, conflict: `Existing effective pre-commit Hook would be disabled: ${target}` };
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { target, managed: false };
    throw error;
  }
}

function isOwnedHook(content: string): boolean {
  return content.replaceAll('\r\n', '\n') === gitHookContract;
}

async function isExecutable(path: string): Promise<boolean> {
  if (process.platform === 'win32') return true;
  return access(path, constants.X_OK).then(() => true, () => false);
}

export async function installGitHook(root: string): Promise<void> {
  await assertGitProjectRoot(root);
  await assertGitHookPathSafe(root);
  const effective = await inspectEffectiveHook(root);
  if (effective.conflict) throw new DomainError('GIT_HOOK_CONFLICT', effective.conflict);
  const directory = join(root, '.githooks');
  const hookPath = join(directory, 'pre-commit');
  let content: string | undefined;
  try {
    content = await readFile(hookPath, 'utf8');
    if (!isOwnedHook(content)) throw new DomainError('GIT_HOOK_CONFLICT', `Existing pre-commit Hook is not owned by Team SDD: ${hookPath}`);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  await mkdir(directory, { recursive: true, mode: 0o755 });
  if (content === undefined) {
    await writeFile(hookPath, gitHookContract, { encoding: 'utf8', mode: 0o755, flag: 'wx' });
  } else if (content !== gitHookContract) {
    await writeFile(hookPath, gitHookContract, 'utf8');
  }
  if (!await isExecutable(hookPath)) {
    const { mode } = await stat(hookPath);
    await chmod(hookPath, (mode & 0o777) | 0o100);
  }
  if (effective.managed) return;
  try {
    await execFileAsync('git', ['config', '--local', 'core.hooksPath', '.githooks'], { cwd: root });
  } catch (error) {
    throw new DomainError('GIT_CONFIG_FAILED', `Unable to configure the local Git Hook path: ${errorMessage(error)}`);
  }
}

export async function inspectGitHook(root: string): Promise<AuditResult> {
  try {
    await assertGitProjectRoot(root);
    await assertGitHookPathSafe(root);
  } catch (error) {
    const domainError = error instanceof DomainError
      ? error
      : new DomainError('GIT_UNAVAILABLE', errorMessage(error));
    return {
      ok: false,
      findings: [finding(
        domainError.code,
        domainError.message,
        '.git',
        domainError.code === 'GIT_REPOSITORY_REQUIRED'
          ? 'Initialize Git before installing the Team SDD Hook.'
          : domainError.code === 'GIT_PROJECT_ROOT_REQUIRED'
            ? 'Run Team SDD from the Git repository root.'
            : domainError.code === 'GIT_HOOK_PATH_UNSAFE'
              ? 'Replace the unsafe Hook path with repository-owned files and directories.'
              : 'Install or repair Git, then rerun Team SDD diagnostics.',
      )],
    };
  }

  const findings: AuditFinding[] = [];
  let effective: EffectiveHook | undefined;
  try {
    effective = await inspectEffectiveHook(root);
    if (effective.conflict) {
      findings.push(finding('GIT_HOOK_CONFLICT', effective.conflict, effective.target, 'Preserve the configured Hook path and integrate Team SDD verification into the existing Hook.'));
    }
  } catch (error) {
    findings.push(finding('GIT_CONFIG_UNREADABLE', `Unable to inspect the effective Git Hook path: ${errorMessage(error)}`, '.git/config', 'Restore readable Git configuration and rerun Team SDD diagnostics.'));
  }
  const hookPath = join(root, '.githooks', 'pre-commit');
  try {
    const content = await readFile(hookPath, 'utf8');
    if (!isOwnedHook(content)) {
      findings.push(finding(
        'GIT_HOOK_CONFLICT',
        'The existing pre-commit Hook is not owned by Team SDD and will not be replaced automatically.',
        '.githooks/pre-commit',
        'Keep the custom Hook or replace it manually with the Team SDD Hook contract.',
      ));
    } else if (content !== gitHookContract || !await isExecutable(hookPath)) {
      findings.push(finding(
        'GIT_HOOK_INVALID',
        'The Team SDD pre-commit Hook must be executable and use LF line endings.',
        '.githooks/pre-commit',
        'Run doctor with fix enabled to reinstall the Team SDD Hook.',
      ));
    }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      findings.push(finding(
        'GIT_HOOK_MISSING',
        'The Team SDD pre-commit Hook is missing.',
        '.githooks/pre-commit',
        'Run doctor with fix enabled to install the Team SDD Hook.',
      ));
    } else {
      findings.push(finding(
        'GIT_HOOK_UNREADABLE',
        `Unable to inspect the Team SDD pre-commit Hook: ${errorMessage(error)}`,
        '.githooks/pre-commit',
        'Restore read access and rerun Team SDD diagnostics.',
      ));
    }
  }

  if (effective && !effective.managed && !effective.conflict) {
    findings.push(finding('GIT_HOOKS_PATH_INVALID', 'The effective Git core.hooksPath is not configured for Team SDD.', '.git/config', 'Run doctor with fix enabled to configure core.hooksPath as .githooks.'));
  }

  return findings.length === 0 ? { ok: true, findings: [] } : { ok: false, findings };
}
