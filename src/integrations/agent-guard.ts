import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

export const claudePreToolUseMatcher = 'Edit|Write|MultiEdit|NotebookEdit';
export const legacyClaudePreToolUseHookCommand = 'node "${CLAUDE_PROJECT_DIR:-.}/node_modules/@zbp/sdd/dist/cli.js" guard-hook';
// Resolve the host-provided project path in Node, not via POSIX-only shell expansion.
export const claudePreToolUseHookCommand = `node -e "const p=require('node:path'),u=require('node:url');const env=process.env.CLAUDE_PROJECT_DIR;const root=env&&p.isAbsolute(env)?env:process.cwd();const cli=p.resolve(root,'node_modules/@zbp/sdd/dist/cli.js');import(u.pathToFileURL(cli).href).then(async m=>{const r=await m.runCli(['guard-hook'],root);process.stdout.write(r.stdout);process.stderr.write(r.stderr);process.exitCode=r.exitCode})"`;

export type GovernedPathCheck = {
  blocked: boolean;
  relativePath?: string;
  reason?: string;
};

export type AgentWriteGuardResult =
  | { allowed: true }
  | {
      allowed: false;
      code: 'GOVERNED_STATE_WRITE_BLOCKED';
      path: string;
      message: string;
      nextStep: string;
    };

function normalizeSeparators(value: string): string {
  return value.replaceAll('\\', '/');
}

function resolveRealAncestor(target: string): string {
  const absolute = resolve(target);
  const trailing: string[] = [];
  let current = absolute;
  while (true) {
    try {
      const resolved = realpathSync.native(current);
      return trailing.length === 0 ? resolved : resolve(resolved, ...trailing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return absolute;
      trailing.push(current.slice(parent.length).replace(/^[/\\]+/, ''));
      current = parent;
    }
  }
}

function findSddProjectRoot(startDir: string, allowGitRoot = true): string | undefined {
  let current = resolveRealAncestor(startDir);
  while (true) {
    if (existsSync(resolve(current, '.sdd')) || existsSync(resolve(current, 'sdd', 'deliveries'))) {
      return current;
    }
    if (existsSync(resolve(current, '.git'))) return allowGitRoot ? current : undefined;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function checkRelativeGovernedPath(normalizedRoot: string, normalizedTarget: string): GovernedPathCheck {
  const foldCase = process.platform === 'win32' || process.platform === 'darwin';
  const rel = normalizeSeparators(relative(
    foldCase ? normalizedRoot.toLowerCase() : normalizedRoot,
    foldCase ? normalizedTarget.toLowerCase() : normalizedTarget,
  ));
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    return { blocked: false };
  }

  if (rel === '.sdd' || rel.startsWith('.sdd/')) {
    return {
      blocked: true,
      relativePath: rel,
      reason: 'Files under .sdd/ are governed by Team SDD Core (config, event logs, and runtime manifests).',
    };
  }

  if (/^sdd\/deliveries\/[^/]+\/delivery\.yaml$/i.test(rel)) {
    return {
      blocked: true,
      relativePath: rel,
      reason: 'delivery.yaml is Engine-managed workflow metadata and cannot be edited directly.',
    };
  }

  if (/^sdd\/deliveries\/[^/]+\/\.(?:execution-selection\.lock|workflow-mutation(?:\.lock|\.pending-[^/]*))(?:\/.*)?$/i.test(rel)) {
    return {
      blocked: true,
      relativePath: rel,
      reason: 'Workflow mutation lock files are managed exclusively by Team SDD Core.',
    };
  }

  return { blocked: false, relativePath: rel };
}

export function isGovernedStatePath(root: string, targetPath: string): GovernedPathCheck {
  if (!targetPath.trim()) return { blocked: false };
  const normalizedRoot = resolveRealAncestor(root);
  const rawTarget = isAbsolute(targetPath) ? resolve(targetPath) : resolve(normalizedRoot, targetPath);
  const resolvedTarget = resolveRealAncestor(rawTarget);
  const direct = checkRelativeGovernedPath(normalizedRoot, resolvedTarget);
  if (direct.blocked) return direct;

  const cwdProject = findSddProjectRoot(normalizedRoot);
  for (const target of new Set([rawTarget, resolvedTarget])) {
    const targetProject = findSddProjectRoot(dirname(target), false);
    for (const project of [resolve(root), normalizedRoot, cwdProject, targetProject]) {
      if (!project) continue;
      const fromProject = checkRelativeGovernedPath(project, target);
      if (fromProject.blocked) return fromProject;
    }
  }
  return direct;
}

function collectCandidatePaths(value: unknown, paths: string[]): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectCandidatePaths(item, paths);
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'notebook_path', 'target_file', 'filePath']) {
    const candidate = record[key];
    if (typeof candidate === 'string' && candidate.trim()) {
      paths.push(candidate);
    }
  }
  if (Array.isArray(record.edits)) {
    collectCandidatePaths(record.edits, paths);
  }
}

export function evaluateAgentHookPayload(input: { root: string; payload: unknown }): AgentWriteGuardResult {
  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    return { allowed: true };
  }
  const record = input.payload as Record<string, unknown>;
  const effectiveRoot = typeof record.cwd === 'string' && isAbsolute(record.cwd) ? record.cwd : input.root;
  const candidatePaths: string[] = [];
  collectCandidatePaths(record.tool_input ?? record, candidatePaths);

  for (const candidate of candidatePaths) {
    const check = isGovernedStatePath(effectiveRoot, candidate);
    if (check.blocked) {
      const displayPath = check.relativePath ?? candidate;
      return {
        allowed: false,
        code: 'GOVERNED_STATE_WRITE_BLOCKED',
        path: displayPath,
        message: `Blocked direct Agent write to governed Team SDD path ${displayPath}: ${check.reason}`,
        nextStep: 'Use Team SDD Core CLI or MCP tools (sdd approve, sdd submit, sdd design decide, sdd execution select, sdd config set) instead of editing governed files directly.',
      };
    }
  }
  return { allowed: true };
}
