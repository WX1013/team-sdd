import type { spawn } from 'node:child_process';
import { lstat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { DomainError } from '../domain/errors.js';

const spawnPortable: typeof spawn = createRequire(import.meta.url)('cross-spawn');

export type RunProcess = (file: string, args: readonly string[], options: { cwd: string }) => Promise<void>;

export const runProcess: RunProcess = async (file, args, options) => {
  await new Promise<void>((resolve, reject) => {
    // cross-spawn handles Windows npm/codex .cmd shims and their quoting; do not enable a general shell.
    const child = spawnPortable(file, args, { ...options, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${file} exited with ${code ?? signal}${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
    });
  });
};

async function ensurePackageManifest(root: string): Promise<void> {
  const path = `${root}/package.json`;
  try {
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new DomainError('NPM_PROJECT_PACKAGE_MISSING', 'Project package.json must be a regular file before --install can run.');
    }
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      await writeFile(path, '{\n  "private": true\n}\n', 'utf8');
      return;
    }
    throw error;
  }
}

export async function installCurrentPackage(input: {
  root: string;
  packageName: string;
  version: string;
  runProcess?: RunProcess;
}): Promise<void> {
  await ensurePackageManifest(input.root);
  try {
    await (input.runProcess ?? runProcess)(
      'npm',
      ['install', '--save-dev', '--save-exact', `${input.packageName}@${input.version}`],
      { cwd: input.root },
    );
  } catch (error) {
    throw new DomainError('PROJECT_NPM_INSTALL_FAILED', `Unable to install ${input.packageName}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
