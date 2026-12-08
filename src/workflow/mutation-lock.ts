import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DomainError } from '../domain/errors.js';
import type { DeliveryId } from '../domain/types.js';
import { assertProjectPath } from '../storage/project-paths.js';

const staleAfterMs = 60_000;
const lockName = '.workflow-mutation.lock';
const stagingPrefix = '.workflow-mutation.pending-';

type LockOwner = { pid: number; hostname: string; createdAt: string };

async function readLockOwner(root: string, lock: string): Promise<LockOwner | undefined> {
  try {
    const path = join(lock, 'owner.json');
    await assertProjectPath(root, path, 'file');
    const owner = JSON.parse(await readFile(path, 'utf8')) as LockOwner;
    if (typeof owner.hostname === 'string' && Number.isInteger(owner.pid) && owner.pid > 0
      && Number.isFinite(Date.parse(owner.createdAt))) return owner;
  } catch {
    // Legacy and damaged lock directories may have no usable owner record.
  }
}

function lockOwnerHasExited(owner: LockOwner): boolean {
  if (owner.hostname !== hostname()) return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

export async function listAbandonedWorkflowStaging(root: string, directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const abandoned: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(stagingPrefix)) continue;
    const staging = join(directory, entry.name);
    const info = await lstat(staging).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!info?.isDirectory() || Date.now() - info.mtimeMs < staleAfterMs) continue;
    const owner = await readLockOwner(root, join(staging, lockName));
    if (!owner || lockOwnerHasExited(owner)) abandoned.push(entry.name);
  }
  return abandoned.sort();
}

async function expiredLockKind(root: string, lock: string): Promise<'owned' | 'empty' | undefined> {
  const owner = await readLockOwner(root, lock);
  if (!owner) {
    try {
      await assertProjectPath(root, lock, 'directory');
      const info = await lstat(lock);
      // Older versions created an empty lock before writing owner.json.
      if (info.isDirectory() && Date.now() - info.mtimeMs >= staleAfterMs && (await readdir(lock)).length === 0) return 'empty';
    } catch {
      // An unreadable or nonempty lock requires inspection.
    }
    return undefined;
  }
  if (Date.now() - Date.parse(owner.createdAt) >= staleAfterMs && lockOwnerHasExited(owner)) return 'owned';
}

export async function expiredWorkflowLock(root: string, lock: string): Promise<boolean> {
  return (await expiredLockKind(root, lock)) !== undefined;
}

export async function clearExpiredWorkflowLock(root: string, lock: string): Promise<boolean> {
  const original = await lstat(lock, { bigint: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (!original?.isDirectory()) return false;
  const kind = await expiredLockKind(root, lock);
  if (!kind) return false;
  const current = await lstat(lock, { bigint: true }).catch(() => undefined);
  if (!current || original.dev !== current.dev || original.ino !== current.ino) return false;

  try {
    if (kind === 'empty') {
      // rmdir refuses any lock that gained an owner while we were checking it.
      await rmdir(lock);
    } else {
      // Preserve the nonempty lock at an inode-specific destination. A concurrent
      // repair cannot rename a newly acquired lock over that destination.
      await rename(lock, lock + `.retired-${original.dev}-${original.ino}`);
    }
    return true;
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

async function lockContentionMessage(root: string, lock: string, id: DeliveryId): Promise<string> {
  if (await expiredWorkflowLock(root, lock)) return `The workflow lock has expired. Run sdd repair ${id} --apply to clear it.`;
  if (await readLockOwner(root, lock)) return 'Another workflow operation holds the lock. Retry after it finishes.';
  return `The workflow lock has no readable owner record. Retry sdd repair ${id} --apply after 60 seconds. If the owner is still unreadable, inspect .workflow-mutation.lock and verify no workflow process is active before moving it.`;
}

export async function withWorkflowLock<T>(root: string, directory: string, id: DeliveryId, operation: (staging: string) => Promise<T>): Promise<T> {
  const lock = join(directory, lockName);
  await assertProjectPath(root, directory, 'directory');
  const staging = await mkdtemp(join(directory, stagingPrefix));
  const prepared = join(staging, lockName);
  try {
    await mkdir(prepared);
    await writeFile(join(prepared, 'owner.json'), JSON.stringify({
      pid: process.pid, hostname: hostname(), createdAt: new Date().toISOString(),
    }), { flag: 'wx' });

    const deadline = Date.now() + 2_000;
    for (;;) {
      const present = await lstat(lock).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
      if (!present) {
        try {
          // Publish a nonempty directory atomically, with owner.json already inside.
          await rename(prepared, lock);
          break;
        } catch (error) {
          if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        }
      }
      if (Date.now() >= deadline) {
        throw new DomainError('DELIVERY_MUTATION_IN_PROGRESS', await lockContentionMessage(root, lock, id));
      }
      await delay(20);
    }

    try {
      return await operation(staging);
    } finally {
      // Unpublish atomically as well, so a crash during cleanup leaves no empty lock.
      await rename(lock, prepared);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
