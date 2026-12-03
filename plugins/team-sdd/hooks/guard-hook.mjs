#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

function resolveRealAncestor(target) {
  const absolute = resolve(target);
  const trailing = [];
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

function findSddProjectRoot(startDir, allowGitRoot = true) {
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

function checkRelativeGovernedPath(normalizedRoot, normalizedTarget) {
  const foldCase = process.platform === 'win32' || process.platform === 'darwin';
  const rel = relative(
    foldCase ? normalizedRoot.toLowerCase() : normalizedRoot,
    foldCase ? normalizedTarget.toLowerCase() : normalizedTarget,
  ).replaceAll('\\', '/');
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    return { blocked: false };
  }
  if (rel === '.sdd' || rel.startsWith('.sdd/')) {
    return { blocked: true, relativePath: rel, reason: 'Files under .sdd/ are governed by Team SDD Core.' };
  }
  if (/^sdd\/deliveries\/[^/]+\/delivery\.yaml$/i.test(rel)) {
    return { blocked: true, relativePath: rel, reason: 'delivery.yaml is Engine-managed workflow metadata.' };
  }
  if (/^sdd\/deliveries\/[^/]+\/\.(?:execution-selection|workflow-mutation)\.lock(?:\/.*)?$/i.test(rel)) {
    return { blocked: true, relativePath: rel, reason: 'Workflow mutation lock files are managed exclusively by Team SDD Core.' };
  }
  return { blocked: false, relativePath: rel };
}

function isGovernedStatePath(root, targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return { blocked: false };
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

function collectCandidatePaths(value, paths) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectCandidatePaths(item, paths);
    return;
  }
  for (const key of ['file_path', 'path', 'notebook_path', 'target_file', 'filePath']) {
    if (typeof value[key] === 'string' && value[key].trim()) paths.push(value[key]);
  }
  if (Array.isArray(value.edits)) collectCandidatePaths(value.edits, paths);
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const raw = await readStdin();
if (!raw.trim()) process.exit(0);

let payload;
try {
  payload = JSON.parse(raw);
} catch {
  process.stderr.write('[GUARD_PAYLOAD_INVALID] Expected a valid JSON hook payload.\n');
  process.exit(2);
}

if (!payload || typeof payload !== 'object' || Array.isArray(payload)) process.exit(0);
const claudeProjectDir = process.env.CLAUDE_PROJECT_DIR;
const effectiveRoot = typeof payload.cwd === 'string' && isAbsolute(payload.cwd)
  ? payload.cwd
  : typeof claudeProjectDir === 'string' && isAbsolute(claudeProjectDir)
    ? claudeProjectDir
    : process.cwd();
const candidates = [];
collectCandidatePaths(payload.tool_input ?? payload, candidates);

for (const candidate of candidates) {
  const verdict = isGovernedStatePath(effectiveRoot, candidate);
  if (verdict.blocked) {
    process.stderr.write(
      `Direct write to governed Team SDD state is blocked.\n\n1. [GOVERNED_STATE_WRITE_BLOCKED] Blocked direct Agent write to governed Team SDD path ${verdict.relativePath ?? candidate}: ${verdict.reason}\n   → Use Team SDD Core CLI or MCP tools instead of editing governed files directly.\n`,
    );
    process.exit(2);
  }
}
