import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function gitUserName(root: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['config', '--get', 'user.name'], { cwd: root });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}
