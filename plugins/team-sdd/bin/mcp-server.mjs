#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function isTeamSddPackageDir(dir) {
  const pkgPath = resolve(dir, 'package.json');
  if (!existsSync(pkgPath)) return false;
  try {
    const manifest = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return manifest && typeof manifest === 'object' && manifest.name === '@zbp/sdd';
  } catch {
    return false;
  }
}

function findFromDir(startDir) {
  let current = resolve(startDir);
  while (true) {
    const installedPkg = resolve(current, 'node_modules', '@zbp', 'sdd');
    const installedEntry = resolve(installedPkg, 'dist', 'mcp-server.js');
    if (existsSync(installedEntry) && isTeamSddPackageDir(installedPkg)) {
      return installedEntry;
    }
    const localEntry = resolve(current, 'dist', 'mcp-server.js');
    if (existsSync(localEntry) && isTeamSddPackageDir(current)) {
      return localEntry;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function findTeamSddMcpServer(startDirs, scriptDir) {
  for (const startDir of startDirs) {
    const found = findFromDir(startDir);
    if (found) return found;
  }

  const sourceRepoRoot = resolve(scriptDir, '..', '..', '..');
  const sourceEntry = resolve(sourceRepoRoot, 'dist', 'mcp-server.js');
  if (existsSync(sourceEntry) && isTeamSddPackageDir(sourceRepoRoot)) {
    return sourceEntry;
  }
  return undefined;
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const projectDir = process.env.CLAUDE_PROJECT_DIR;
const startDirs = [
  ...(typeof projectDir === 'string' && isAbsolute(projectDir) ? [projectDir] : []),
  process.cwd(),
];
const target = findTeamSddMcpServer(startDirs, scriptDir);
if (!target) {
  process.stderr.write(
    'Team SDD (@zbp/sdd) MCP runtime not found in this project. Run `npx @zbp/sdd init --install` in the project root first.\n',
  );
  process.exit(1);
}

await import(pathToFileURL(target).href);
