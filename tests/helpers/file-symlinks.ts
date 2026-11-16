import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Probe the OS privilege instead of counting an inability to create the test fixture as a product failure.
export const canCreateFileSymlinks = await (async () => {
  const root = await mkdtemp(join(tmpdir(), 'sdd-symlink-capability-'));
  try {
    await writeFile(join(root, 'target'), 'fixture');
    await symlink(join(root, 'target'), join(root, 'link'), 'file');
    return true;
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
})();
