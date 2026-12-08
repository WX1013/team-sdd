import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { assertProjectPath } from '../storage/project-paths.js';

const approvalToolNames = ['sdd_approve', 'sdd_decide_design'] as const;
export const approvalAskRules = approvalToolNames.map((tool) => `mcp__team-sdd__${tool}` as const);

export type ApprovalAskRule = (typeof approvalAskRules)[number];
export const approvalAskHosts = ['claude', 'codebuddy'] as const;
export type ApprovalAskHost = (typeof approvalAskHosts)[number];

function approvalToolAutoAllowed(allow: unknown): boolean {
  if (!Array.isArray(allow)) return false;
  const rules = ['mcp__team_sdd', 'mcp__team_sdd__*', ...approvalAskRules.map((rule) => rule.replaceAll('-', '_'))];
  return allow.some((rule: unknown) => typeof rule === 'string' &&
    rules.includes(rule.toLowerCase().replaceAll('-', '_').replace(/\(\s*\*?\s*\)$/, '')));
}

type CodexServerPolicy = {
  default_tools_approval_mode?: string;
  tools?: Record<string, { approval_mode?: string }>;
};
type McpServers = Record<string, CodexServerPolicy>;
type ApprovalSettings = {
  permissions?: { allow?: unknown; ask?: unknown; defaultMode?: string };
  mcpServers?: McpServers;
  mcp_servers?: McpServers;
  plugins?: Record<string, { mcp_servers?: McpServers }>;
};

async function readClaudeSettings(root: string, file: string): Promise<ApprovalSettings> {
  const path = join(root, '.claude', file);
  await assertProjectPath(root, path, 'file');
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid Claude settings.');
    return parsed as ApprovalSettings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

export async function hasClaudeApprovalAskRules(root: string, workspaceRoot: string): Promise<boolean> {
  if (!isAbsolute(workspaceRoot)) return false;
  try {
    const [requested, workspace] = await Promise.all([realpath(root), realpath(workspaceRoot)]);
    if (requested !== workspace) return false;
    const [project, local] = await Promise.all([
      readClaudeSettings(root, 'settings.json'),
      readClaudeSettings(root, 'settings.local.json'),
    ]);
    const ask = project.permissions?.ask;
    const mode = local.permissions?.defaultMode ?? project.permissions?.defaultMode;
    return Array.isArray(ask) && approvalAskRules.every((rule) => ask.includes(rule))
      && mode !== 'bypassPermissions' && mode !== 'auto' && mode !== 'dontAsk';
  } catch {
    return false;
  }
}

function codexToolAutoAllowed(server: CodexServerPolicy | undefined): boolean {
  return server !== undefined && approvalToolNames.some((tool) =>
    (server?.tools?.[tool]?.approval_mode ?? server?.default_tools_approval_mode) === 'approve');
}

export async function projectApprovalAutoAllowPaths(root: string): Promise<string[]> {
  const paths = [
    ...approvalAskHosts.flatMap((host) => [`.${host}/settings.json`, `.${host}/settings.local.json`]),
    '.agents/plugins/team-sdd/.mcp.json',
    '.codex/config.toml',
  ];

  const allowed = await Promise.all(paths.map(async (path) => {
    try {
      const absolutePath = join(root, path);
      await assertProjectPath(root, absolutePath, 'file');
      const content = await readFile(absolutePath, 'utf8');
      const config: ApprovalSettings | null = path.endsWith('.toml') ? parseToml(content) : JSON.parse(content);
      return approvalToolAutoAllowed(config?.permissions?.allow)
        || codexToolAutoAllowed(config?.mcpServers?.['team-sdd'])
        || codexToolAutoAllowed(config?.mcp_servers?.['team-sdd'])
        || Object.entries(config?.plugins ?? {}).some(([id, plugin]) =>
          (id === 'team-sdd' || id.startsWith('team-sdd@')) && codexToolAutoAllowed(plugin?.mcp_servers?.['team-sdd']));
    } catch {
      // This diagnostic checks readable project settings only.
      return false;
    }
  }));
  return paths.filter((_, index) => allowed[index]);
}
