import { lstat, mkdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DomainError } from '../domain/errors.js';
import type { DeliveryId } from '../domain/types.js';
import { assertProjectPath } from '../storage/project-paths.js';

const staleAfterMs = 60_000;

export async function expiredWorkflowLock(root: string, lock: string): Promise<boolean> {
  try {
    const path = join(lock, 'owner.json');
    await assertProjectPath(root, path, 'file');
    const owner = JSON.parse(await readFile(path, 'utf8')) as { pid: number; hostname: string; createdAt: string };
    const createdAt = Date.parse(owner.createdAt);
    if (owner.hostname !== hostname() || !Number.isInteger(owner.pid) || owner.pid <= 0
      || !Number.isFinite(createdAt) || Date.now() - createdAt < staleAfterMs) return false;
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
    return false;
  } catch {
    // A missing or unreadable owner never proves that another process is gone.
    return false;
  }
}

export async function clearExpiredWorkflowLock(root: string, lock: string): Promise<boolean> {
  const original = await lstat(lock, { bigint: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (!original?.isDirectory() || !await expiredWorkflowLock(root, lock)) return false;
  const current = await lstat(lock, { bigint: true }).catch(() => undefined);
  if (!current || original.dev !== current.dev || original.ino !== current.ino) return false;

  // Keep the nonempty retired directory at an inode-specific destination. A concurrent
  // repair that checked the same owner cannot rename a newly acquired lock over it.
  const retired = lock + `.retired-${original.dev}-${original.ino}`;
  try {
    await rename(lock, retired);
    return true;
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

export async function withWorkflowLock<T>(root: string, directory: string, id: DeliveryId, operation: () => Promise<T>): Promise<T> {
  const lock = join(directory, '.workflow-mutation.lock');
  const owner = join(lock, 'owner.json');
  const deadline = Date.now() + 2_000;
  for (;;) {
    await assertProjectPath(root, directory, 'directory');
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) {
        const expired = await expiredWorkflowLock(root, lock);
        throw new DomainError('DELIVERY_MUTATION_IN_PROGRESS', expired
          ? `The workflow lock has expired. Run sdd repair ${id} --apply to clear it.`
          : 'Another workflow operation holds the lock. Retry after it finishes.');
      }
      await delay(20);
    }
  }

  try {
    await writeFile(owner, JSON.stringify({ pid: process.pid, hostname: hostname(), createdAt: new Date().toISOString() }), { flag: 'wx' });
  } catch (error) {
    // Retain the lock if writing the owner failed partway.
    await rmdir(lock).catch(() => {});
    throw error;
  }
  try {
    return await operation();
  } finally {
    await unlink(owner);
    await rmdir(lock);
  }
}
