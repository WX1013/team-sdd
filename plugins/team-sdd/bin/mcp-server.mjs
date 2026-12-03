#!/usr/bin/env node
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function realEntry(root, parts) {
  let current = root;
  try {
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !(index === parts.length - 1 ? stat.isFile() : stat.isDirectory())) return undefined;
    }
    return current;
  } catch {
    return undefined;
  }
}

function runtimeEntry(root, prefix) {
  const manifest = realEntry(root, [...prefix, 'package.json']);
  if (!manifest) return undefined;
  try {
    if (JSON.parse(readFileSync(manifest, 'utf8'))?.name !== '@zbp/sdd') return undefined;
    return realEntry(root, [...prefix, 'dist', 'mcp-server.js']);
  } catch {
    return undefined;
  }
}

function workspaceDirectories(start) {
  const candidates = [];
  let current = start;
  for (;;) {
    candidates.push(current);
    try {
      const marker = lstatSync(join(current, '.git'));
      if (marker.isDirectory() || marker.isFile()) return candidates;
      return [start];
    } catch (error) {
      if (error?.code !== 'ENOENT') return [start];
    }
    const parent = dirname(current);
    if (parent === current) return [start]; // Outside Git, never use ancestor installations.
    current = parent;
  }
}

function findRuntime() {
  const launcher = realpathSync.native(fileURLToPath(import.meta.url));
  const sourceRoot = resolve(dirname(launcher), '..', '..', '..');
  // Only the launcher shipped inside this package may use its adjacent build.
  const ownLauncher = realEntry(sourceRoot, ['plugins', 'team-sdd', 'bin', 'mcp-server.mjs']);
  if (ownLauncher === launcher) {
    const ownBuild = runtimeEntry(sourceRoot, []);
    if (ownBuild) return ownBuild;
  }

  // A host-approved project may opt into its installed npm dependency, never a bare workspace build.
  // Codex may launch in the plugin cache; do not search that cache for a workspace.
  const explicitProject = process.env.CLAUDE_PROJECT_DIR || process.env.SDD_PROJECT_DIR;
  if (explicitProject && !isAbsolute(explicitProject)) return undefined;
  const project = explicitProject || process.cwd();
  let start;
  try {
    start = realpathSync.native(project);
  } catch {
    return undefined;
  }
  for (const directory of workspaceDirectories(start)) {
    const installed = runtimeEntry(directory, ['node_modules', '@zbp', 'sdd']);
    if (installed) return installed;
  }
  return undefined;
}

const target = findRuntime();
if (!target) {
  process.stderr.write('Team SDD (@zbp/sdd) MCP runtime not found in this project. Run `npx @zbp/sdd init --install` in the trusted project root first. For a standalone Codex plugin, set SDD_PROJECT_DIR to that absolute project path before launching Codex.\n');
  process.exit(1);
}

await import(pathToFileURL(target).href);
