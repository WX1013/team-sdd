import { lstat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DomainError } from '../domain/errors.js';

/** The caller selects the project root; paths below it must not redirect through links. */
export async function assertProjectPath(root: string, target: string, kind: 'file' | 'directory'): Promise<void> {
  const absoluteRoot = resolve(root);
  const path = relative(absoluteRoot, resolve(target));
  if (!path || isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) {
    throw new DomainError('PROJECT_PATH_UNSAFE', `Path must be inside the project: ${target}`);
  }
  const parts = path.split(sep);
  let current = absoluteRoot;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const expected = index === parts.length - 1 ? kind : 'directory';
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink() || (expected === 'directory' ? !stat.isDirectory() : !stat.isFile())) {
        throw new DomainError('PROJECT_PATH_UNSAFE', `Expected a real ${expected} under the project root: ${current}`);
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}
